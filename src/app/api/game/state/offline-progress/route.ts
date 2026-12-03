// ============================================
// IndustriaX: Offline Progress API
// POST handler — server-authoritative offline tick
// computation with optimistic locking. Client-sent
// `ticks` and `gameState` are IGNORED. The server
// computes elapsed ticks from last_tick_at and runs
// runServerTicks() server-side.
//
// Engine config and tick tunables (tick interval, max
// offline ticks, min offline floor, max tick rate) come
// from loadTickSettlementContext() — the SAME loader the
// action / live-tick path uses, so an absence settles
// identically whichever request runs first. No code-level
// fallbacks: any missing / invalid value → 503 (SEC-002).
// ============================================

import { NextResponse } from "next/server";
import { getDbClient } from '@/lib/db/access';
import { verifyAuth } from "@/lib/auth/verifyAuth";
import { checkRateLimit, RATE_LIMITS } from "@/lib/auth/rateLimiter";
import { logActionAsync } from "@/lib/auth/gameStateValidator";
import {
  loadServerGameStateForTick,
  isServerGameStateAvailable,
} from "@/lib/db/game/serverGameState";
import {
  settleOfflineProgress,
  type OfflineProgressOutcome,
} from "@/lib/game/actions/server/shared/offlineProgressSettlement";
import type { OfflineSettlementSummary } from "@/lib/game/actions/server/shared/offlineSettlementSummary";
import {
  loadTickSettlementContext,
  type TickSettlementContext,
} from "@/lib/game/actions/server/shared/tickSettlementContext";
import type { ServerGameData } from "@/lib/game/shared/types/types";
import type { ProductionSnapshot } from "@/lib/game/production/productionCalculator";
import { recordTickResponse } from "@/lib/game/production/observability";

// ─── Helper: Type guard for ServerGameData ───────────────────────────
// RULES.md [PRF-012] — narrow `unknown` (JSONB value) at the trust boundary
// via a type predicate, rather than `as unknown as ServerGameData`. We only
// check for the fields the engine actually reads top-level; nested shape is
// validated by runServerTicks.

function isServerGameData(value: unknown): value is ServerGameData {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.money === "number" &&
    typeof obj.gameTick === "number" &&
    typeof obj.gameSpeed === "number"
  );
}

// ─── POST Response Type ─────────────────────────────────────────────────

interface OfflinePostResponse {
  newState: ServerGameData;
  // null when elapsedTicks <= 0 (sub-floor absence or zero game_speed),
  // meaning no engine pass ran. Per RULES.md [SEC-011] — a required
  // (non-nullable) field must NOT receive `null`; use the type system to
  // express "absent" rather than literal null. Clients read this field
  // only when ticksApplied > 0.
  productionSnapshot: ProductionSnapshot | null;
  /** Offline ticks being reported to the player (= offlineSummary.ticksApplied). */
  ticksApplied: number;
  /** Real seconds covered by the reported offline settlement(s). */
  elapsedSeconds: number;
  /**
   * Server-authoritative earnings since the player left (T10): includes
   * ticks an earlier action / live tick already credited. Use this for
   * the dialog — the client store may already contain the money. null
   * when there is nothing to report.
   */
  offlineSummary: OfflineSettlementSummary | null;
  /** Post-request `server_game_state.state_version`. */
  stateVersion: number;
}

/** Per-user, time-sensitive settlement result: never cacheable (B6). */
const NO_STORE = { "Cache-Control": "no-store" } as const;

// ─── Main POST Handler (Phase 2.5: Server-Authoritative) ────────────────

export async function POST(request: Request) {
  // ✅ Auth check
  const auth = await verifyAuth();
  if (!auth.success) return auth.response;

  // Rate limit server-authoritative offline settlement.
  const rateLimitResponse = await checkRateLimit(
    auth.userId,
    RATE_LIMITS.serverTick,
    "/api/game/state/offline-progress",
  );
  if (rateLimitResponse) return rateLimitResponse;

  // Read request body (for audit; ticks is NOT trusted — only logged)
  let body: { ticks?: number; userId?: string } = {};
  try {
    body = await request.json();
  } catch {
    // Body is optional — proceed with defaults
  }

  // ✅ Ownership check: userId in request must match authenticated user
  if (body.userId && body.userId !== auth.userId) {
    console.warn(
      `[OfflineAPI] User ${auth.userId} attempted offline compute for ${body.userId}`,
    );
    return NextResponse.json(
      {
        error: "You can only compute offline progress for your own game",
        code: "FORBIDDEN_OWNERSHIP",
      },
      { status: 403 },
    );
  }

  // ─── Load Authoritative Server State ──────────────────────────────────

  if (!isServerGameStateAvailable()) {
    return NextResponse.json(
      { error: "Service temporarily unavailable — database not configured" },
      { status: 503 },
    );
  }

  const serverState = await loadServerGameStateForTick(auth.userId);

  if (!serverState) {
    return NextResponse.json(
      { error: "No authoritative server state found", code: "NO_SERVER_STATE" },
      { status: 404 },
    );
  }

  // ✅ Account lock check
  if (serverState.is_locked) {
    return NextResponse.json(
      {
        error: serverState.lock_reason || "Account is locked",
        code: "ACCOUNT_LOCKED",
      },
      { status: 403 },
    );
  }

  // ─── Compute Elapsed Ticks (Server-Authoritative) ─────────────────────
  // Use server's last_tick_at and game_speed — ignore any client-sent ticks.
  // Engine config + tick tunables from the loader shared with the action /
  // live-tick path (item 9), and the SAME tick math (SERVER_TIME_AUDIT
  // T1/T10/A8). NO code-level fallbacks (SEC-002).

  let tickContext: TickSettlementContext;
  try {
    tickContext = await loadTickSettlementContext();
  } catch (err) {
    console.error("[OfflineAPI] Tick settlement config unavailable:", err);
    return NextResponse.json(
      { error: "Game config unavailable — cannot compute ticks", code: "CONFIG_UNAVAILABLE" },
      { status: 503 },
    );
  }
  const { config, settlementConfig } = tickContext;

  const timeClient = getDbClient();
  if (!timeClient) {
    return NextResponse.json(
      { error: "Service temporarily unavailable — database not configured" },
      { status: 503 },
    );
  }
  const { data: serverNowData, error: serverNowError } =
    await timeClient.rpc("now_iso");
  if (serverNowError || !serverNowData) {
    console.error(
      "[OfflineAPI] Failed to read server time:",
      serverNowError?.message ?? "no data",
    );
    return NextResponse.json(
      { error: "Server time unavailable", code: "SERVER_TIME_UNAVAILABLE" },
      { status: 503 },
    );
  }
  const serverNow = String(serverNowData);
  const nowMs = new Date(serverNow).getTime();
  if (!Number.isFinite(nowMs)) {
    console.error("[OfflineAPI] Invalid server time", { serverNow });
    return NextResponse.json(
      { error: "Invalid tick timestamp", code: "INVALID_TICK_TIMESTAMP" },
      { status: 503 },
    );
  }

  // Up to one retry: a lost CAS race (a concurrent live tick / action
  // settled first) is re-read and re-settled — the retry only sees time
  // after the winner's cursor, so nothing is double-applied (T11).
  let current = serverState;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const prepared = prepareOfflineInput(current);
    if (!prepared.ok) return prepared.response;

    let outcome: OfflineProgressOutcome;
    try {
      // Sequential by design: the retry depends on the previous attempt.
      // eslint-disable-next-line no-await-in-loop
      outcome = await settleOfflineProgress({
        userId: auth.userId,
        serverState: current,
        fullState: prepared.fullState,
        gameSpeed: prepared.gameSpeed,
        config,
        settlementConfig,
        serverNow,
        serverNowMs: nowMs,
        lastTickMs: prepared.lastTickMs,
      });
    } catch (err) {
      console.error("[OfflineAPI] runServerTicks failed:", err);
      return NextResponse.json(
        { error: "Tick computation failed — server engine error" },
        { status: 500 },
      );
    }

    if (outcome.kind === "invalid") {
      return NextResponse.json(
        { error: outcome.error, code: outcome.code },
        { status: outcome.status },
      );
    }

    if (outcome.kind === "noop") {
      // PR-BP-5 §7: zero-tick offline response — no snapshot to install.
      recordTickResponse(false);
      return NextResponse.json({
        newState: outcome.newState,
        productionSnapshot: null,
        ticksApplied: 0,
        elapsedSeconds: Math.floor(outcome.settlement.elapsedMs / 1000),
        offlineSummary: null,
        stateVersion: outcome.stateVersion,
      } satisfies OfflinePostResponse, { headers: NO_STORE });
    }

    if (outcome.kind === "settled") {
      logActionAsync({
        userId: auth.userId,
        actionType: "tick",
        payload: {
          offlineTicksRequested: body.ticks ?? null,
          offlineTicksApplied: outcome.settlement.ticks,
          offlineSummaryTicks: outcome.summary?.ticksApplied ?? 0,
          forfeitedMs: outcome.settlement.forfeitedMs,
        },
        gameTick: outcome.newGameTick,
        moneyAfter: outcome.newMoney,
        isValid: true,
      });

      // PR-BP-5 §7: record whether the offline tick produced a snapshot.
      recordTickResponse(outcome.productionSnapshot != null);

      const summary = outcome.summary;
      return NextResponse.json({
        newState: outcome.newState,
        productionSnapshot: outcome.productionSnapshot,
        // The dialog reports everything credited since the player left,
        // including ticks already settled by an earlier action/live tick.
        ticksApplied: summary?.ticksApplied ?? 0,
        elapsedSeconds: summary ? Math.floor(summary.elapsedMs / 1000) : 0,
        offlineSummary: summary,
        stateVersion: outcome.stateVersion,
      } satisfies OfflinePostResponse, { headers: NO_STORE });
    }

    // CAS failed: lost race (version moved) → retry once; same version →
    // real DB failure → fail closed.
    let fresh: Awaited<ReturnType<typeof loadServerGameStateForTick>>;
    try {
      // eslint-disable-next-line no-await-in-loop -- re-read after lost CAS
      fresh = await loadServerGameStateForTick(auth.userId);
    } catch (err) {
      console.error("[OfflineAPI] Re-read after CAS failure failed:", err);
      fresh = null;
    }
    if (!fresh || Number(fresh.state_version) === outcome.expectedVersion) {
      return NextResponse.json(
        { error: "Failed to persist offline progress — retry", code: "OFFLINE_PERSIST_FAILED" },
        { status: 503 },
      );
    }
    if (fresh.is_locked) {
      return NextResponse.json(
        { error: fresh.lock_reason || "Account is locked", code: "ACCOUNT_LOCKED" },
        { status: 403 },
      );
    }
    if (attempt === 1) {
      return NextResponse.json(
        {
          error: "Concurrent state change — please retry",
          code: "STATE_VERSION_CONFLICT",
          stateVersion: Number(fresh.state_version),
        },
        { status: 409 },
      );
    }
    current = fresh;
  }

  // Unreachable: the loop always returns.
  return NextResponse.json(
    { error: "Concurrent state change — please retry", code: "STATE_VERSION_CONFLICT" },
    { status: 409 },
  );
}

// ─── Helper: validate one loaded row before settlement ──────────────────

function prepareOfflineInput(
  row: NonNullable<Awaited<ReturnType<typeof loadServerGameStateForTick>>>,
):
  | { ok: true; fullState: ServerGameData; gameSpeed: number; lastTickMs: number }
  | { ok: false; response: Response } {
  const lastTickMs =
    typeof row.last_tick_at === "string"
      ? new Date(row.last_tick_at).getTime()
      : Number.NaN;
  if (!Number.isFinite(lastTickMs)) {
    console.error("[OfflineAPI] Invalid tick timestamp", { lastTickAt: row.last_tick_at });
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid tick timestamp", code: "INVALID_TICK_TIMESTAMP" },
        { status: 503 },
      ),
    };
  }

  // Fail-closed on invalid game_speed (SEC-010: allowed set {1,2,5,10}).
  const gameSpeed = Number(row.game_speed);
  if (![1, 2, 5, 10].includes(gameSpeed)) {
    console.error("[OfflineAPI] Invalid game_speed in server state:", row.game_speed);
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid game speed in state", code: "INVALID_GAME_SPEED" },
        { status: 503 },
      ),
    };
  }

  // Validate at the trust boundary (no `as` cast on JSONB).
  const fullState = row.full_state;
  if (!isServerGameData(fullState)) {
    console.error("[OfflineAPI] Corrupt full_state in server state:", typeof fullState);
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Corrupt game state", code: "INVALID_FULL_STATE" },
        { status: 503 },
      ),
    };
  }
  return { ok: true, fullState, gameSpeed, lastTickMs };
}
