import { NextResponse } from "next/server";
import { applyElapsedTicks } from "@/lib/auth/applyElapsedTicks";
import { extractValidatedSaveFields } from "@/lib/auth/gameStateValidator";
import {
  loadServerGameStateForAction,
  saveServerGameStateOptimistic,
  type ServerGameStateForAction,
} from "@/lib/db/game/serverGameState";
import { asFullState, stripUIFields } from "@/lib/db/game/serverGameStatePayload";
import type { Json } from "@/lib/db/types";
import type { ServerGameData } from "@/lib/game/shared/types/types";
import type { ProductionSnapshot } from "@/lib/game/production/productionCalculator";
import { buildMarketSupplyProjection } from "@/lib/game/production/snapshot/marketSupplyProjection";
import type { ActionResponse } from "./actionTypes";
import { buildDenormalizedStatePatchFields } from "./denormalizedStatePatch";
import type { PersistResult } from "./persistenceTypes";

const ALLOWED_GAME_SPEEDS = [1, 2, 5, 10] as const;

type ElapsedSuccess = {
  activeServerState: ServerGameStateForAction;
  elapsedTicks: number;
  /**
   * ProductionSnapshot matched to the post-tick `activeServerState`.
   * `null` when no ticks were applied (no new authoritative snapshot).
   * Phase 13 invariant: never persisted in `full_state`; client-only.
   */
  productionSnapshot: ProductionSnapshot | null;
  /**
   * Authoritative DB time (now_iso) at which this settlement ran. Handlers
   * that change the tick rate (set_game_speed) rebase the unsettled
   * remainder against it (item 11).
   */
  serverNow: string;
};

/**
 * Outcome of one settle-and-CAS attempt.
 *   - `done`: settled (or nothing to settle) — success.
 *   - `cas_failed`: the CAS write returned no row (lost race OR DB error;
 *     the caller disambiguates by re-reading the row).
 *   - `error`: fail-closed response already built.
 */
type AttemptOutcome =
  | ({ kind: "done" } & ElapsedSuccess)
  | { kind: "cas_failed"; expectedVersion: number }
  | { kind: "error"; response: Response };

function errorResponse(status: number, error: string, code: string, extra: Record<string, unknown> = {}): Response {
  return NextResponse.json(
    { valid: false, error, code, ...extra } satisfies ActionResponse & Record<string, unknown>,
    { status },
  );
}

async function settleOnce(
  serverState: ServerGameStateForAction,
  userId: string,
): Promise<AttemptOutcome> {
  const rawGameSpeed = Number(serverState.game_speed);
  if (!ALLOWED_GAME_SPEEDS.includes(rawGameSpeed as 1 | 2 | 5 | 10)) {
    console.error("[ActionAPI] Invalid game_speed in server state:", serverState.game_speed);
    return {
      kind: "error",
      response: errorResponse(503, "Invalid game speed in state", "INVALID_GAME_SPEED"),
    };
  }

  const elapsed = await applyElapsedTicks(
    (serverState.full_state as unknown as ServerGameData) ?? ({} as ServerGameData),
    serverState.last_tick_at ?? null,
    rawGameSpeed,
  );
  const expectedVersion = Number(serverState.state_version);
  if (!Number.isInteger(expectedVersion) || expectedVersion < 0) {
    console.error("[ActionAPI] Invalid state_version for elapsed-tick persist:", serverState.state_version);
    return {
      kind: "error",
      response: errorResponse(503, "Server tick state invalid — retry", "INVALID_STATE_VERSION"),
    };
  }

  if (elapsed.elapsedTicks <= 0 && serverState.last_tick_at) {
    // Sub-tick (or negative) elapsed: cursor untouched so the remainder
    // carries over to the next settlement.
    return {
      kind: "done",
      activeServerState: serverState,
      elapsedTicks: 0,
      productionSnapshot: null,
      serverNow: elapsed.serverNow,
    };
  }

  if (elapsed.elapsedTicks <= 0) {
    // CRIT-3: cursor init also refreshes the denormalized columns from the
    // overlaid full_state so a stale row self-heals. CAS on the read version.
    const denormalizedFields = buildDenormalizedStatePatchFields(
      elapsed.state as unknown as Record<string, unknown>,
      serverState,
    );
    const initialized = await saveServerGameStateOptimistic(userId, expectedVersion, {
      ...denormalizedFields,
      last_tick_at: elapsed.nextTickAt,
      last_saved_at: elapsed.serverNow,
    }).catch((err) => {
      console.error("[ActionAPI] Failed to initialize tick cursor:", err);
      return null;
    });
    if (!initialized) return { kind: "cas_failed", expectedVersion };
    return {
      kind: "done",
      activeServerState: initialized as ServerGameStateForAction,
      elapsedTicks: 0,
      productionSnapshot: null,
      serverNow: elapsed.serverNow,
    };
  }

  try {
    extractValidatedSaveFields(elapsed.state as unknown as Record<string, unknown>);
  } catch (err) {
    console.error("[ActionAPI] elapsed.state field validation failed:", err);
    return {
      kind: "error",
      response: errorResponse(503, "Server tick state invalid — retry", "ELAPSED_TICK_INVALID"),
    };
  }

  const denormalizedFields = buildDenormalizedStatePatchFields(
    elapsed.state as unknown as Record<string, unknown>,
    serverState,
  );

  const persisted = await saveServerGameStateOptimistic(userId, expectedVersion, {
    // C-003: strip UI keys before coercing to full_state.
    full_state: asFullState(stripUIFields(elapsed.state as unknown as Record<string, unknown>)),
    // PR-BP-2 (V-032): server-only supply projection column, stamped with
    // the same DB clock as last_tick_at (SERVER_TIME_AUDIT A6).
    market_supply: buildMarketSupplyProjection(
      elapsed.productionSnapshot,
      elapsed.serverNow,
    ) as unknown as Json,
    ...denormalizedFields,
    state_version: expectedVersion + 1,
    // T1: advance the cursor only by the time converted into ticks
    // (remainder carries over); never blindly to serverNow.
    last_tick_at: elapsed.nextTickAt,
    last_saved_at: elapsed.serverNow,
  }).catch((err) => {
    console.error("[ActionAPI] Failed to persist elapsed-tick state:", err);
    return null;
  });
  if (!persisted) return { kind: "cas_failed", expectedVersion };

  return {
    kind: "done",
    activeServerState: persisted as ServerGameStateForAction,
    elapsedTicks: elapsed.elapsedTicks,
    productionSnapshot: elapsed.productionSnapshot,
    serverNow: elapsed.serverNow,
  };
}

/**
 * Re-read the row after a failed CAS write. Returns:
 *   - the fresh row when `state_version` moved (a concurrent writer won —
 *     a retryable race, not an outage);
 *   - an error response when the read fails / the row vanished / the
 *     version did NOT move (the write failed for a real DB reason →
 *     fail-closed 503).
 */
async function rereadAfterCasFailure(
  userId: string,
  expectedVersion: number,
): Promise<{ ok: true; row: ServerGameStateForAction } | { ok: false; response: Response }> {
  let row: ServerGameStateForAction | null;
  try {
    row = await loadServerGameStateForAction(userId);
  } catch (err) {
    console.error("[ActionAPI] Re-read after elapsed-tick CAS failure failed:", err);
    row = null;
  }
  const persistFailed = errorResponse(
    503,
    "Server failed to apply elapsed ticks — retry",
    "ELAPSED_TICK_PERSIST_FAILED",
  );
  if (!row) return { ok: false, response: persistFailed };
  if (Number(row.state_version) === expectedVersion) {
    // Version unchanged → the update did not lose a race; it failed.
    return { ok: false, response: persistFailed };
  }
  if (row.is_locked) {
    return {
      ok: false,
      response: errorResponse(403, row.lock_reason ?? "Account locked", "ACCOUNT_LOCKED"),
    };
  }
  return { ok: true, row };
}

/**
 * Settle elapsed server time for `serverState` and persist it with a
 * state_version CAS (the CAS is what prevents two concurrent settlements
 * — live tick, action, offline-progress — from crediting the same
 * interval twice).
 *
 * T11: a lost CAS race is retried once against a fresh read (the retry
 * settles only the time after the winner's cursor, so nothing is
 * double-applied). If the retry loses again the caller gets a retryable
 * 409 `ELAPSED_TICK_CONFLICT` carrying the current `stateVersion`. Real DB
 * failures stay fail-closed 503 `ELAPSED_TICK_PERSIST_FAILED`.
 */
export async function applyElapsedServerTime(
  serverState: ServerGameStateForAction,
  userId: string,
): Promise<PersistResult<ElapsedSuccess>> {
  try {
    const first = await settleOnce(serverState, userId);
    if (first.kind === "done") return { ok: true, ...stripKind(first) };
    if (first.kind === "error") return { ok: false, response: first.response };

    const reread = await rereadAfterCasFailure(userId, first.expectedVersion);
    if (!reread.ok) return reread;

    const second = await settleOnce(reread.row, userId);
    if (second.kind === "done") return { ok: true, ...stripKind(second) };
    if (second.kind === "error") return { ok: false, response: second.response };

    const latest = await rereadAfterCasFailure(userId, second.expectedVersion);
    if (!latest.ok) return latest;
    return {
      ok: false,
      response: errorResponse(
        409,
        "Concurrent state change — refetch and retry",
        "ELAPSED_TICK_CONFLICT",
        { stateVersion: Number(latest.row.state_version) },
      ),
    };
  } catch (err) {
    console.error("[ActionAPI] applyElapsedTicks failed:", err);
    return {
      ok: false,
      response: errorResponse(503, "Server tick computation unavailable — retry", "ELAPSED_TICK_FAILED"),
    };
  }
}

function stripKind(outcome: { kind: "done" } & ElapsedSuccess): ElapsedSuccess {
  return {
    activeServerState: outcome.activeServerState,
    elapsedTicks: outcome.elapsedTicks,
    productionSnapshot: outcome.productionSnapshot,
    serverNow: outcome.serverNow,
  };
}
