/**
 * time-audit (area B — time API).
 *
 * POST /api/game/state/live-tick:
 *  - B2: `gameTick: Number(activeServerState.game_tick)` is serialized
 *        without a finiteness check (SEC-006) -> NaN becomes `null`.
 *  - B3: the guest path calls bootstrap_guest (creates/looks up an
 *        account) BEFORE the rate limiter runs, so a rate-limited caller
 *        still triggers a DB write per request.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/verifyAuth", () => ({ verifyAuth: vi.fn() }));
vi.mock("@/lib/db/auth/bootstrapRpcs.server", () => ({
  callBootstrapGuest: vi.fn(),
  rowErrorCode: vi.fn(() => null),
}));
vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { serverTick: { maxRequests: 12, windowMs: 60_000, failClosed: true } },
}));
vi.mock("@/lib/db/game/serverGameState", () => ({
  isServerGameStateAvailable: vi.fn(() => true),
  loadServerGameStateForAction: vi.fn(),
}));
vi.mock("@/lib/game/actions/server/shared/actionPersistence", () => ({
  applyElapsedServerTime: vi.fn(),
}));
vi.mock("@/lib/game/production/observability", () => ({ recordTickResponse: vi.fn() }));

import { verifyAuth } from "@/lib/auth/verifyAuth";
import { callBootstrapGuest } from "@/lib/db/auth/bootstrapRpcs.server";
import { checkRateLimit } from "@/lib/auth/rateLimiter";
import { loadServerGameStateForAction } from "@/lib/db/game/serverGameState";
import { applyElapsedServerTime } from "@/lib/game/actions/server/shared/actionPersistence";
import { POST } from "@/app/api/game/state/live-tick/route";

const fn = (f: unknown) => f as ReturnType<typeof vi.fn>;
const req = (body: Record<string, unknown> = {}) =>
  new Request("http://localhost/api/game/state/live-tick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function serverRow(gameTick: unknown) {
  return {
    full_state: { gameTick: 10 },
    game_tick: gameTick,
    game_speed: 1,
    state_version: 1,
    last_tick_at: "2026-07-12T00:00:00.000Z",
    is_locked: false,
    lock_reason: null,
  };
}

describe("time-audit B: live-tick response", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fn(verifyAuth).mockResolvedValue({ success: true, userId: "u1" });
    fn(checkRateLimit).mockResolvedValue(null);
    fn(loadServerGameStateForAction).mockResolvedValue(serverRow(10));
    fn(callBootstrapGuest).mockResolvedValue({
      ok: true,
      row: { status: "OK_EXISTING", user_id: "guest-1" },
    });
  });

  it("control: returns ticksApplied + finite integer gameTick on the happy path", async () => {
    fn(applyElapsedServerTime).mockResolvedValue({
      ok: true,
      activeServerState: serverRow(15),
      elapsedTicks: 5,
      productionSnapshot: null,
    });
    const res = await POST(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ticksApplied).toBe(5);
    expect(Number.isInteger(body.gameTick)).toBe(true);
  });

  it("B2: a non-finite game_tick is refused (SEC-006), not serialized as null", async () => {
    fn(applyElapsedServerTime).mockResolvedValue({
      ok: true,
      activeServerState: serverRow("corrupt"),
      elapsedTicks: 1,
      productionSnapshot: null,
    });
    const res = await POST(req());
    expect(res.status).toBe(503);
  });

  it("B3: a rate-limited guest does not reach bootstrap_guest", async () => {
    fn(verifyAuth).mockResolvedValue({ success: false, response: new Response(null, { status: 401 }) });
    fn(checkRateLimit).mockResolvedValue(new Response(null, { status: 429 }));
    const res = await POST(req({ deviceId: "device-abc" }));
    expect(res.status).toBe(429);
    expect(fn(callBootstrapGuest)).not.toHaveBeenCalled();
  });
});
