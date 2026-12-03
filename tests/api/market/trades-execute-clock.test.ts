/**
 * tests/api/market/trades-execute-clock.test.ts
 *
 * SERVER_TIME_AUDIT A8: POST /api/market/trades/execute must judge the
 * trade cooldown and persist `last_trade_at` with the authoritative DB
 * clock (now_iso), never Node `Date.now()`, and fail closed when the DB
 * clock is unavailable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DB_NOW = "2026-07-14T12:00:00.000Z";
const DB_NOW_MS = Date.parse(DB_NOW);
const COOLDOWN_SECONDS = 10;

const clock = { fail: false };
const rpc = vi.fn(async (name: string) => {
  if (name === "now_iso") {
    return clock.fail
      ? { data: null, error: { message: "clock down" } }
      : { data: DB_NOW, error: null };
  }
  return { data: null, error: null };
});

const TABLE_DATA: Record<string, unknown> = {
  game_config_market: [
    { resource_id: "iron", base_price: 10, sector: "raw", elasticity: 0.4 },
    { resource_id: "copper", base_price: 20, sector: "raw", elasticity: 0.4 },
  ],
  server_market_state: { prices: [] },
  game_config_market_history: null,
};

function chain(table: string) {
  const result = { data: TABLE_DATA[table] ?? null, error: null };
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "in", "insert", "order", "limit"]) c[m] = () => c;
  c.single = async () => result;
  c.maybeSingle = async () => result;
  c.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return c;
}

vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({ rpc, from: (t: string) => chain(t) }),
}));
vi.mock("@/lib/auth/verifyAuth", () => ({
  verifyAuth: vi.fn(async () => ({ success: true, userId: "user-1" })),
}));
vi.mock("@/lib/auth/guestCheck", () => ({
  getUserGuestStatus: vi.fn(async () => ({ isGuest: false })),
}));
vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { action: { maxRequests: 20, windowMs: 60_000, failClosed: true } },
}));
vi.mock("@/lib/auth/gameStateValidator", () => ({
  isAccountLocked: vi.fn(async () => ({ locked: false })),
  logActionAsync: vi.fn(),
}));
vi.mock("@/lib/auth/admin", () => ({ isAdminUserDb: async () => false }));
vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  getBalance: () => ({
    trade: {
      cooldownSeconds: COOLDOWN_SECONDS,
      slippageCoefficient: 0.001,
      maxSlippage: 0.5,
      commissionRate: 0.05,
    },
  }),
}));
vi.mock("@/lib/db/game/trades", () => ({ recordTrade: vi.fn(async () => undefined) }));
const loadState = vi.fn();
const saveState = vi.fn();
vi.mock("@/lib/db/game/serverGameState", () => ({
  loadServerGameStateForTrade: (...a: unknown[]) => loadState(...a),
  saveServerGameStateOptimistic: (...a: unknown[]) => saveState(...a),
}));

import { POST } from "@/app/api/market/trades/execute/route";

function tradeRequest() {
  return new Request("http://localhost/api/market/trades/execute", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ giveResource: "iron", giveAmount: 10, receiveResource: "copper" }),
  });
}

function stateWithLastTrade(lastTradeAt: string | null) {
  return {
    resources: { iron: 1000, copper: 0 },
    full_state: { money: 100, resourceCapacity: {} },
    state_version: 1,
    game_tick: 5,
    last_trade_at: lastTradeAt,
  };
}

describe("POST /api/market/trades/execute — DB clock (A8)", () => {
  beforeEach(() => {
    clock.fail = false;
    rpc.mockClear();
    loadState.mockReset();
    saveState.mockReset();
    saveState.mockResolvedValue({ resources: { iron: 990, copper: 4 }, game_tick: 5, state_version: 2 });
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("enforces the cooldown on the DB clock even when the host clock ran ahead", async () => {
    vi.setSystemTime(new Date(DB_NOW_MS + 60 * 60 * 1000)); // host +1h
    loadState.mockResolvedValue(stateWithLastTrade(new Date(DB_NOW_MS - 5_000).toISOString()));

    const res = await POST(tradeRequest());
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.code).toBe("TRADE_COOLDOWN");
    expect(body.retryAfter).toBe(5);
    expect(saveState).not.toHaveBeenCalled();
  });

  it("allows the trade once the DB clock passed the cooldown and persists last_trade_at = now_iso", async () => {
    vi.setSystemTime(new Date(DB_NOW_MS - 60 * 60 * 1000)); // host -1h
    loadState.mockResolvedValue(stateWithLastTrade(new Date(DB_NOW_MS - 30_000).toISOString()));

    const res = await POST(tradeRequest());

    expect(res.status).toBe(200);
    expect(saveState).toHaveBeenCalledTimes(1);
    const patch = saveState.mock.calls[0][2] as { last_trade_at: string };
    expect(patch.last_trade_at).toBe(DB_NOW);
  });

  it("fails closed (503) without persisting when the DB clock is unavailable", async () => {
    clock.fail = true;
    loadState.mockResolvedValue(stateWithLastTrade(null));

    const res = await POST(tradeRequest());
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.code).toBe("SERVER_TIME_UNAVAILABLE");
    expect(saveState).not.toHaveBeenCalled();
  });

  it("fails closed (503) on a corrupt last_trade_at instead of skipping the cooldown", async () => {
    loadState.mockResolvedValue(stateWithLastTrade("not-a-timestamp"));

    const res = await POST(tradeRequest());

    expect(res.status).toBe(503);
    expect(saveState).not.toHaveBeenCalled();
  });
});
