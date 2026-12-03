// ============================================
// IndustriaX: Server Game State API
// GET/POST endpoint for authoritative server state
// This is the SOURCE OF TRUTH for logged-in users
// LEAN MVP — slim player_progress sync
// ============================================

import { NextResponse } from "next/server";
import { getDbClient } from "@/lib/db/access";
import { verifyAuthAndOwnership } from "@/lib/auth/verifyAuth";
import { checkRateLimit, RATE_LIMITS } from "@/lib/auth/rateLimiter";
import { getServerNowISOOrNull } from "@/lib/auth/serverTime";
import {
  validateGameState,
  extractValidatedSaveFields,
  generateChecksum,
  logActionAsync,
  isAccountLocked,
  flagCheatAttempt,
} from "@/lib/auth/gameStateValidator";
import {
  classifyClientBaseVersion,
  mergeClientOwnedSyncFields,
  parseClientBaseVersion,
} from "@/lib/auth/syncSnapshotPolicy";
import { isAdminUserDb } from "@/lib/auth/admin";
import {
  loadServerGameStateLite,
  initializeGuestGameState,
  buildCompleteFullStateForServerRow,
  saveServerGameStateOptimistic,
  syncPlayerProgressGameState,
  isServerGameStateAvailable,
  type ServerGameStateLite,
} from "@/lib/db/game/serverGameState";
import {
  asFullState,
  stripUIFields,
} from "@/lib/db/game/serverGameStatePayload";

// GET /api/game/state/sync?userId=xxx - Load authoritative server game state
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const userId = searchParams.get("userId");

  if (!userId) {
    return NextResponse.json({ error: "userId is required" }, { status: 400 });
  }

  const auth = await verifyAuthAndOwnership(userId);
  if (!auth.success) return auth.response;

  const rateLimitResponse = await checkRateLimit(
    auth.userId,
    RATE_LIMITS.sync,
    "/api/game/state/sync",
  );
  if (rateLimitResponse) return rateLimitResponse;

  const lockStatus = await isAccountLocked(auth.userId);
  // Admin identity: admin_users table only (fail closed, no env fallback).
  const isLockedAdmin = lockStatus.locked && (await isAdminUserDb(auth.userId));
  if (lockStatus.locked && !isLockedAdmin) {
    return NextResponse.json(
      {
        error: "Account is locked",
        code: "ACCOUNT_LOCKED",
        reason: lockStatus.reason,
      },
      { status: 403 },
    );
  }

  // Admin override: if admin is locked (e.g., by cheat detection), allow access but log
  if (isLockedAdmin) {
    console.warn(
      `[GameStateAPI] Admin ${auth.userId} bypassing account lock for GET`,
    );
  }

  if (!isServerGameStateAvailable()) {
    return NextResponse.json(
      { error: "Service temporarily unavailable — database not configured" },
      { status: 503 },
    );
  }

  let data = await loadServerGameStateLite(userId);
  if (!data) {
    // No row found (PGRST116) — treat as new user.
    const initialized = await initializeGuestGameState(userId);
    if (!initialized) {
      return NextResponse.json(
        { error: "Failed to initialize game state", code: "STATE_INIT_FAILED" },
        { status: 500 },
      );
    }
    data = initialized;
  }

  let completeFullState;
  try {
    completeFullState = await buildCompleteFullStateForServerRow(data);
  } catch (err) {
    console.error("[GameStateAPI] full_state hydration failed:", err);
    return NextResponse.json(
      { error: "Invalid server game state", code: "INVALID_SERVER_STATE" },
      { status: 503 },
    );
  }

  // Audit log — values validated inside logActionAsync per [SEC-011].
  // Pass raw `Number()` (no `|| 0`); if NaN/non-integer, logActionAsync
  // warns and skips the insert instead of silently writing 0.
  logActionAsync({
    userId: auth.userId,
    actionType: "load",
    payload: { source: "server_game_state" },
    gameTick: Number(data.game_tick),
    moneyAfter: Number(data.money),
    isValid: true,
    validationRisk: "none",
  });

  // C7 audit fix: support a `?fields=summary` query that skips the full
  // ~200KB fullState payload. Callers that only need the denormalized
  // columns (e.g. for the /admin/players table) get a 1KB response.
  // Default remains full payload for backward compat — the existing
  // CloudSyncService.load() path needs the full state.
  const fields = (searchParams.get("fields") ?? "full").toLowerCase();
  if (fields === "summary") {
    return NextResponse.json({
      data: {
        money: data.money,
        totalMoneyEarned: data.total_money_earned,
        researchPoints: data.research_points,
        buildingsCount: data.buildings_count,
        gameTick: data.game_tick,
        gameSpeed: data.game_speed,
        stateHash: data.state_hash,
        stateVersion: data.state_version,
        lastTickAt: data.last_tick_at,
        lastSavedAt: data.last_saved_at,
        cheatFlagCount: data.cheat_flag_count,
      },
      isNew: false,
    });
  }

  // C7 audit fix: cap the full state payload. A runaway DB row with
  // unbounded growth (e.g. a bug that writes event log into full_state)
  // would otherwise be exfiltratable at 20/min × 200KB.
  const payloadJson = JSON.stringify(completeFullState);
  const MAX_FULL_STATE_BYTES = 1_048_576; // 1 MiB
  if (payloadJson.length > MAX_FULL_STATE_BYTES) {
    console.warn(
      `[GameStateAPI] user ${auth.userId} fullState is ${payloadJson.length} bytes — exceeds ${MAX_FULL_STATE_BYTES}; returning summary only`,
    );
    return NextResponse.json({
      data: {
        money: data.money,
        totalMoneyEarned: data.total_money_earned,
        researchPoints: data.research_points,
        buildingsCount: data.buildings_count,
        gameTick: data.game_tick,
        gameSpeed: data.game_speed,
        stateHash: data.state_hash,
        stateVersion: data.state_version,
        lastTickAt: data.last_tick_at,
        lastSavedAt: data.last_saved_at,
        cheatFlagCount: data.cheat_flag_count,
        oversize: true,
      },
      isNew: false,
    });
  }

  return NextResponse.json({
    data: {
      fullState: completeFullState,
      money: data.money,
      totalMoneyEarned: data.total_money_earned,
      researchPoints: data.research_points,
      buildings: data.buildings,
      buildingsCount: data.buildings_count,
      completedResearch: data.completed_research,
      resources: data.resources,
      workers: data.workers,
      gameTick: data.game_tick,
      gameSpeed: data.game_speed,
      stateHash: data.state_hash,
      stateVersion: data.state_version,
      lastTickAt: data.last_tick_at,
      lastSavedAt: data.last_saved_at,
      cheatFlagCount: data.cheat_flag_count,
    },
    isNew: false,
  });
}


// POST /api/game/state/sync - Cloud save of client-owned settings.
//
// Contract (time audit T3 / T11, 2026-12-03):
//   request  { userId, gameState, clientStateVersion, fingerprintHash?, deviceId? }
//            `clientStateVersion` is REQUIRED: the server state_version the
//            client snapshot was built on (from GET / previous save / 409 body).
//   200      { saved, stateHash, stateVersion, appliedFields, rejectedFields, validation }
//   400      BASE_VERSION_REQUIRED | VALIDATION_FAILED | invalid body
//   409      STATE_VERSION_CONFLICT + serverState { fullState, stateVersion, stateHash }
//            when clientStateVersion != current server version (stale tab) or
//            when the CAS loses a race. Nothing is persisted; no cheat flag.
//
// The server row is authoritative. Only CLIENT_OWNED_SYNC_FIELDS
// (syncSnapshotPolicy.ts) are copied from the client snapshot; every
// economy / timer / reward / tick / speed field keeps the server value
// (RULES.md SEC-001). `game_speed` is never written here — only the
// set_game_speed action may change it (it settles elapsed time first).
// `lastOnlineTimestamp` is stamped from the DB clock; client timestamps
// are ignored by the tick-rate anti-cheat.
export async function POST(request: Request) {
  let body: {
    userId?: string;
    gameState?: Record<string, unknown>;
    clientStateVersion?: unknown;
    // Phase 1: optional fingerprint/device_id from client (correlation only)
    fingerprintHash?: string;
    deviceId?: string;
  };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { userId, gameState } = body ?? {};

  if (
    !userId ||
    !gameState ||
    typeof gameState !== "object" ||
    Array.isArray(gameState)
  ) {
    return NextResponse.json(
      { error: "userId and gameState are required" },
      { status: 400 },
    );
  }

  const auth = await verifyAuthAndOwnership(userId);
  if (!auth.success) return auth.response;

  const rateLimitResponse = await checkRateLimit(
    auth.userId,
    RATE_LIMITS.sync,
    "/api/game/state/sync",
  );
  if (rateLimitResponse) return rateLimitResponse;

  // Check if account is locked (admins bypass lock — they can self-unlock via admin panel)
  const lockStatus = await isAccountLocked(auth.userId);
  // Admin identity: admin_users table only (fail closed, no env fallback).
  const isUserAdmin = await isAdminUserDb(auth.userId);
  if (lockStatus.locked && !isUserAdmin) {
    return NextResponse.json(
      {
        error: "Account is locked",
        code: "ACCOUNT_LOCKED",
        reason: lockStatus.reason,
      },
      { status: 403 },
    );
  }

  // Admin override: if admin is locked (e.g., by cheat detection), allow save but log
  if (lockStatus.locked && isUserAdmin) {
    console.warn(
      `[GameStateAPI] Admin ${auth.userId} bypassing account lock for POST`,
    );
  }

  // T3: the client MUST declare the server version its snapshot is based on.
  const clientStateVersion = parseClientBaseVersion(body.clientStateVersion);
  if (clientStateVersion === null) {
    return NextResponse.json(
      {
        error:
          "clientStateVersion (the server state version this snapshot is based on) is required",
        code: "BASE_VERSION_REQUIRED",
      },
      { status: 400 },
    );
  }

  if (!isServerGameStateAvailable()) {
    return NextResponse.json(
      { error: "Service temporarily unavailable — database not configured" },
      { status: 503 },
    );
  }

  // Phase 4.4 (BUG-074): server timestamp from the DB clock; fail closed
  // (SEC-002) instead of falling back to the Node clock.
  const supabaseForTime = getDbClient();
  const serverTimestamp = supabaseForTime
    ? await getServerNowISOOrNull(supabaseForTime)
    : null;
  const serverNowMs =
    serverTimestamp == null ? Number.NaN : Date.parse(serverTimestamp);
  if (serverTimestamp == null || !Number.isFinite(serverNowMs)) {
    console.error(
      "[GameStateAPI] now_iso() RPC unavailable — failing the save closed. " +
        "Client should retry.",
    );
    return NextResponse.json(
      {
        error: "Server time source unavailable — retry",
        code: "SERVER_TIME_UNAVAILABLE",
      },
      { status: 503 },
    );
  }

  // Load the authoritative row. A missing row is seeded with the canonical
  // initial state (version 1); the client's base version is then compared
  // against that seed like any other row.
  let serverRow: ServerGameStateLite | null;
  try {
    serverRow = await loadServerGameStateLite(userId);
  } catch (err) {
    console.error("[GameStateAPI] failed to load server state:", err);
    return NextResponse.json(
      { error: "Failed to load server state", code: "STATE_LOAD_FAILED" },
      { status: 503 },
    );
  }
  if (!serverRow) {
    const initialized = await initializeGuestGameState(userId);
    if (!initialized) {
      return NextResponse.json(
        { error: "Failed to initialize game state", code: "STATE_INIT_FAILED" },
        { status: 500 },
      );
    }
    serverRow = initialized as unknown as ServerGameStateLite;
  }

  const serverVersion = Number(serverRow.state_version);
  if (!Number.isInteger(serverVersion) || serverVersion < 0) {
    console.error(
      `[GameStateAPI] state_version invalid: ${String(serverRow.state_version)}`,
    );
    return NextResponse.json(
      { error: "Invalid server state version", code: "INVALID_STATE_VERSION" },
      { status: 503 },
    );
  }

  let serverFullState: Record<string, unknown>;
  try {
    serverFullState = (await buildCompleteFullStateForServerRow(
      serverRow,
    )) as unknown as Record<string, unknown>;
  } catch (err) {
    console.error("[GameStateAPI] full_state hydration failed:", err);
    return NextResponse.json(
      { error: "Invalid server game state", code: "INVALID_SERVER_STATE" },
      { status: 503 },
    );
  }

  // T3/T11: a snapshot built on an older (or impossible newer) version is
  // stale. Return the authoritative state, persist nothing, and do NOT
  // raise a cheat flag — the drift is explained by version history.
  const versionVerdict = classifyClientBaseVersion(
    clientStateVersion,
    serverVersion,
  );
  if (versionVerdict.kind !== "current") {
    logActionAsync({
      userId: auth.userId,
      actionType: "save",
      payload: {
        source: "server_game_state",
        conflict: versionVerdict.kind,
        clientStateVersion,
        serverStateVersion: serverVersion,
      },
      gameTick: Number(serverRow.game_tick),
      moneyAfter: Number(serverRow.money),
      isValid: false,
      validationRisk: "none",
      rejectionReason: `Stale snapshot: base version ${clientStateVersion} != server version ${serverVersion}`,
    });
    return stateVersionConflictResponse({
      fullState: serverFullState,
      stateVersion: serverVersion,
      stateHash: serverRow.state_hash ?? undefined,
    });
  }

  // The snapshot claims to be built on the current server version, so any
  // tick/economy drift from the server row cannot be explained by version
  // history — validate it (server-owned timestamps only) and flag tampering.
  const previousServerStampMs = Date.parse(String(serverRow.last_tick_at ?? ""));
  const validation = await validateGameState(gameState, serverFullState, {
    serverNowMs,
    previousServerStampMs: Number.isFinite(previousServerStampMs)
      ? previousServerStampMs
      : undefined,
  });

  if (validation.riskLevel === "critical" || validation.riskLevel === "high") {
    // Admin bypass (high only). CRITICAL violations are NEVER bypassed
    // (production incident 2026-08-06). With the allow-list merge below a
    // bypassed save still cannot write economy fields.
    if (isUserAdmin && validation.riskLevel !== "critical") {
      console.warn(
        `[GameStateAPI] Admin ${auth.userId} bypassing cheat detection (high only): ${validation.violations.join("; ")}`,
      );
      logActionAsync({
        userId: auth.userId,
        actionType: "save",
        payload: {
          source: "server_game_state",
          violations: validation.violations,
          riskLevel: validation.riskLevel,
          adminBypass: true,
        },
        gameTick: Number(serverFullState.gameTick),
        moneyAfter: Number(serverFullState.money),
        checksum: validation.checksum,
        isValid: false,
        validationRisk: validation.riskLevel,
        rejectionReason: `Admin bypass: ${validation.riskLevel} violation: ${validation.violations.join("; ")}`,
      });
    } else {
      await flagCheatAttempt(
        auth.userId,
        validation.riskLevel === "critical"
          ? "state_tampering"
          : "money_manipulation",
        `Server state sync rejected: ${validation.violations.join("; ")}`,
        validation.riskLevel,
        { fingerprintHash: body.fingerprintHash, deviceId: body.deviceId },
      );

      logActionAsync({
        userId: auth.userId,
        actionType: "save",
        payload: {
          source: "server_game_state",
          violations: validation.violations,
          riskLevel: validation.riskLevel,
        },
        gameTick: Number(serverFullState.gameTick),
        moneyAfter: Number(serverFullState.money),
        checksum: validation.checksum,
        isValid: false,
        validationRisk: validation.riskLevel,
        rejectionReason: `${validation.riskLevel} violation: ${validation.violations.join("; ")}`,
      });

      return NextResponse.json(
        {
          error: "Game state validation failed",
          code: "VALIDATION_FAILED",
          violations: validation.violations,
          riskLevel: validation.riskLevel,
        },
        { status: 400 },
      );
    }
  }

  // Server row is authoritative: copy only allow-listed client-owned fields
  // (UI fields are never in the allow-list, so stripUIFields is implicit;
  // it is still applied as defense-in-depth on the server-derived state).
  const merge = mergeClientOwnedSyncFields(
    serverFullState,
    gameState as Record<string, unknown>,
  );
  const persistedFullState = stripUIFields(merge.state);
  // FIX 9: server-stamp lastOnlineTimestamp from the DB clock.
  persistedFullState.lastOnlineTimestamp = serverNowMs;

  // [SEC-011] defense-in-depth on the (server-derived) denormalized columns.
  let saveFields;
  try {
    saveFields = extractValidatedSaveFields(persistedFullState);
  } catch (err) {
    console.error("[GameStateAPI] game state field validation failed:", err);
    return NextResponse.json(
      { error: "Invalid game state fields", code: "INVALID_SAVE_FIELDS" },
      { status: 503 },
    );
  }
  const { money, totalMoneyEarned, researchPoints, buildingsCount, gameTick } =
    saveFields;

  const stateHash = generateChecksum(persistedFullState);
  const nextStateVersion = serverVersion + 1;
  // CAS on the version the CLIENT snapshot was based on (== serverVersion,
  // checked above). `game_speed` and `last_tick_at` are deliberately absent:
  // speed changes only via set_game_speed, tick settlement only via
  // applyElapsedTicks / offline-progress / live-tick.
  const upsertData = await saveServerGameStateOptimistic(
    userId,
    clientStateVersion,
    {
      money,
      total_money_earned: totalMoneyEarned,
      research_points: researchPoints,
      buildings: asFullState(persistedFullState.buildings),
      buildings_count: buildingsCount,
      completed_research: asFullState(persistedFullState.completedResearch),
      resources: asFullState(persistedFullState.resources),
      workers: asFullState(persistedFullState.workers),
      game_tick: gameTick,
      full_state: asFullState(persistedFullState),
      state_hash: stateHash,
      state_version: nextStateVersion,
      last_saved_at: serverTimestamp,
    },
  );

  if (!upsertData) {
    // CAS miss or DB error: a concurrent writer beat us. Return the fresh
    // authoritative state so CloudSyncService.save() can hydrate (BUG-073).
    let serverStateForClient: ConflictServerState | null = null;
    try {
      const currentRow = await loadServerGameStateLite(userId);
      if (currentRow) {
        const hydrated = await buildCompleteFullStateForServerRow(currentRow);
        serverStateForClient = {
          fullState: hydrated as unknown as Record<string, unknown>,
          stateVersion: Number(currentRow.state_version),
          stateHash: currentRow.state_hash ?? undefined,
        };
      }
    } catch (reloadErr) {
      console.error(
        "[GameStateAPI] failed to reload state for 409 body:",
        reloadErr,
      );
    }
    return stateVersionConflictResponse(serverStateForClient);
  }

  // Legacy player_progress projection mirrors the persisted full_state.
  await syncPlayerProgressGameState(userId, persistedFullState);

  if (merge.rejected.length > 0) {
    console.warn(
      `[GameStateAPI] user ${auth.userId} sync: invalid client-owned fields ignored: ${merge.rejected.join(", ")}`,
    );
  }

  logActionAsync({
    userId: auth.userId,
    actionType: "save",
    payload: {
      source: "server_game_state",
      buildingsCount,
      riskLevel: validation.riskLevel,
      stateVersion: nextStateVersion,
      appliedFields: merge.applied,
      rejectedFields: merge.rejected,
    },
    gameTick,
    moneyAfter: money,
    checksum: stateHash,
    isValid: validation.isValid,
    validationRisk: validation.riskLevel,
  });

  return NextResponse.json({
    saved: true,
    stateHash,
    stateVersion: nextStateVersion,
    appliedFields: merge.applied,
    rejectedFields: merge.rejected,
    validation: {
      isValid: validation.isValid,
      riskLevel: validation.riskLevel,
      ...(validation.violations.length > 0
        ? { violations: validation.violations }
        : {}),
    },
  });
}

interface ConflictServerState {
  fullState?: Record<string, unknown>;
  stateVersion?: number;
  stateHash?: string;
}

function stateVersionConflictResponse(
  serverState: ConflictServerState | null,
): NextResponse {
  return NextResponse.json(
    {
      error:
        "State version conflict — server state changed. Re-fetch and retry.",
      code: "STATE_VERSION_CONFLICT",
      ...(serverState ? { serverState } : {}),
    },
    { status: 409 },
  );
}
