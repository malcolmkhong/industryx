import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit, RATE_LIMITS } from "@/lib/auth/rateLimiter";
import { verifyAuth } from "@/lib/auth/verifyAuth";
import {
  callBootstrapGuest,
  rowErrorCode,
} from "@/lib/db/auth/bootstrapRpcs.server";
import {
  isServerGameStateAvailable,
  loadServerGameStateForAction,
} from "@/lib/db/game/serverGameState";
import { applyElapsedServerTime } from "@/lib/game/actions/server/shared/actionPersistence";
import { recordTickResponse } from "@/lib/game/production/observability";
import { withoutOfflineSettlement } from "@/lib/game/actions/server/shared/offlineSettlementSummary";

interface LiveTickBody {
  deviceId?: unknown;
}

export async function POST(request: Request) {
  const auth = await verifyAuth(request as NextRequest);
  const body = (await request.json().catch(() => ({}))) as LiveTickBody;
  const deviceId =
    typeof body.deviceId === "string" ? body.deviceId.trim() : "";

  // SERVER_TIME_AUDIT B3: rate-limit BEFORE the guest bootstrap_guest RPC so
  // a throttled caller cannot trigger a DB write per request. Authenticated
  // users are keyed by userId; guests by their deviceId (the same key the
  // guest path always used, so existing buckets stay continuous). A caller
  // with neither an auth session nor a deviceId never reaches the RPC.
  if (!auth.success && !deviceId) return auth.response;
  const rateLimitId = auth.success ? auth.userId : `guest:${deviceId}`;
  const rateLimitResponse = await checkRateLimit(
    rateLimitId,
    RATE_LIMITS.serverTick,
    "/api/game/state/live-tick",
  );
  if (rateLimitResponse) return rateLimitResponse;

  let userId: string;
  if (auth.success) {
    userId = auth.userId;
  } else {
    const guestUserId = await resolveGuestUserId(deviceId);
    if (!guestUserId) return auth.response;
    userId = guestUserId;
  }

  if (!isServerGameStateAvailable()) {
    return NextResponse.json(
      { error: "Server unavailable", code: "SERVER_UNAVAILABLE" },
      { status: 503 },
    );
  }

  const serverState = await loadServerGameStateForAction(userId);
  if (!serverState) {
    return NextResponse.json(
      {
        error: "No authoritative server state found",
        code: "NO_SERVER_STATE",
      },
      { status: 404 },
    );
  }

  if (serverState.is_locked) {
    return NextResponse.json(
      {
        error: serverState.lock_reason ?? "Account locked",
        code: "ACCOUNT_LOCKED",
      },
      { status: 403 },
    );
  }

  const elapsedResult = await applyElapsedServerTime(serverState, userId);
  if (!elapsedResult.ok) return elapsedResult.response;

  const { activeServerState, elapsedTicks, productionSnapshot } = elapsedResult;
  const newState = activeServerState.full_state;
  if (!newState || typeof newState !== "object" || Array.isArray(newState)) {
    return NextResponse.json(
      { error: "Corrupt game state", code: "INVALID_FULL_STATE" },
      { status: 503 },
    );
  }

  // PR-BP-5 §7 (NEW-TEST-031 telemetry variant): track snapshot installation
  // rate at the response boundary. `productionSnapshot != null` means the
  // tick produced a usable snapshot for the UI; null means zero-tick or
  // cold-start (per audit §1.1 V-001). The admin telemetry endpoint reads
  // these counters to surface installation drift.
  // SEC-006 (SERVER_TIME_AUDIT B2): never serialize a non-finite tick or
  // version — JSON turns NaN/Infinity into null and the client would adopt it.
  const gameTick = Number(activeServerState.game_tick);
  const stateVersion = Number(activeServerState.state_version);
  if (!Number.isFinite(gameTick) || !Number.isFinite(stateVersion)) {
    console.error("[live-tick] non-finite game_tick/state_version", { userId });
    return NextResponse.json(
      { error: "Corrupt game state", code: "INVALID_GAME_TICK" },
      { status: 503 },
    );
  }

  recordTickResponse(productionSnapshot != null);

  // `_offlineSettlement` is server-owned (claimed via /offline-progress);
  // never hand it to the client, which could echo it back through sync.
  return NextResponse.json({
    newState: withoutOfflineSettlement(newState),
    ticksApplied: elapsedTicks,
    gameTick,
    stateVersion,
    productionSnapshot: elapsedResult.productionSnapshot,
  }, { headers: { "Cache-Control": "no-store" } });
}

async function resolveGuestUserId(deviceId: string): Promise<string | null> {
  if (!deviceId) return null;

  const guest = await callBootstrapGuest({
    deviceId,
    fingerprintHash: null,
  });
  if (!guest.ok) return null;

  const row = guest.row;
  const err = rowErrorCode(row);
  if (err || !row.user_id) return null;
  // bootstrap_guest returns "OK_CREATED" or "OK_EXISTING" — accept either.
  if (row.status !== "OK_CREATED" && row.status !== "OK_EXISTING") return null;

  return row.user_id;
}
