/**
 * tests/api/market/trades-execute-trade-stats.test.ts
 *
 * POST /api/market/trades/execute owns `stats.tradesCompleted`: it is
 * incremented in the same state_version-guarded write as the trade and
 * returned to the client. A corrupt persisted counter fails closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTradesCompleted } from "@/lib/game/market/trade/tradeStats";

const DB_NOW = "2026-12-03T00:15:00.000Z";

const rpc = vi.fn(async (name: string) =>
  name === "now_iso" ? { data: DB_NOW, error: null } : { data: null, error: null },
);

const TABLE_DATA: Record<string, unknown> = {
  game_config_market: [
    { resource_id: "iron", base_price: 10, sector: "raw", elasticity: 0.4 },
    { resource_id: "copper", base_price: 20, sector: "raw", elasticity: 0.4 },
  ],
  server_market_state: {
    prices: [
      { resource: "iron", currentPrice: 10, basePrice: 10 },
      { resource: "copper", currentPrice: 20, basePrice: 20 },
    ],
    active_global_event: null,
  },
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
    trade: { cooldownSeconds: 10, slippageCoefficient: 0, maxSlippage: 0.5, commissionRate: 0 },
  }),
}));
vi.mock("@/lib/db/game/trades", () => ({ recordTrade: vi.fn(async () => undefined) }));

let fullState: Record<string, unknown> = {};
const saveState = vi.fn();
vi.mock("@/lib/db/game/serverGameState", () => ({
  loadServerGameStateForTrade: vi.fn(async () => ({
    resources: { iron: 1000, copper: 0 },
    full_state: fullState,
    state_version: 1,
    game_tick: 5,
    last_trade_at: null,
  })),
  saveServerGameStateOptimistic: (...a: unknown[]) => saveState(...a),
}));

import { POST } from "@/app/api/market/trades/execute/route";

async function trade() {
  const res = await POST(
    new Request("http://localhost/api/market/trades/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ giveResource: "iron", giveAmount: 10, receiveResource: "copper" }),
    }),
  );
  return { res, body: await res.json() };
}

describe("nextTradesCompleted", () => {
  it("starts at 1 when stats or the counter is missing", () => {
    expect(nextTradesCompleted(undefined)).toEqual({ ok: true, next: 1 });
    expect(nextTradesCompleted({})).toEqual({ ok: true, next: 1 });
    expect(nextTradesCompleted({ tradesCompleted: null })).toEqual({ ok: true, next: 1 });
  });
  it("increments a valid counter", () => {
    expect(nextTradesCompleted({ tradesCompleted: 4 })).toEqual({ ok: true, next: 5 });
  });
  it("rejects corrupt counters", () => {
    for (const bad of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, "3"]) {
      expect(nextTradesCompleted({ tradesCompleted: bad }).ok).toBe(false);
    }
  });
});

describe("POST /api/market/trades/execute — server-owned tradesCompleted", () => {
  beforeEach(() => {
    saveState.mockReset();
    saveState.mockResolvedValue({ resources: { iron: 990, copper: 5 }, game_tick: 5, state_version: 2 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("increments stats.tradesCompleted in the same optimistic write and returns it", async () => {
    fullState = { money: 100, resourceCapacity: {}, stats: { tradesCompleted: 4, factoriesBuilt: 2 } };
    const { res, body } = await trade();
    expect(res.status).toBe(200);
    expect(body.tradesCompleted).toBe(5);

    expect(saveState).toHaveBeenCalledTimes(1);
    const [userId, expectedVersion, patch] = saveState.mock.calls[0] as [
      string,
      number,
      { full_state: { stats: Record<string, unknown> }; state_version: number },
    ];
    expect(userId).toBe("user-1");
    expect(expectedVersion).toBe(1);
    expect(patch.state_version).toBe(2);
    expect(patch.full_state.stats).toEqual({ tradesCompleted: 5, factoriesBuilt: 2 });
  });

  it("starts the counter at 1 for saves without stats", async () => {
    fullState = { money: 100, resourceCapacity: {} };
    const { res, body } = await trade();
    expect(res.status).toBe(200);
    expect(body.tradesCompleted).toBe(1);
  });

  it("fails closed on a corrupt persisted counter without persisting", async () => {
    fullState = { money: 100, resourceCapacity: {}, stats: { tradesCompleted: -3 } };
    const { res, body } = await trade();
    expect(res.status).toBe(503);
    expect(body.code).toBe("INVALID_TRADE_STATS");
    expect(saveState).not.toHaveBeenCalled();
  });

  it("does not report a counter when the optimistic write conflicts", async () => {
    fullState = { money: 100, resourceCapacity: {}, stats: { tradesCompleted: 4 } };
    saveState.mockResolvedValue(null);
    const { res, body } = await trade();
    expect(res.status).toBe(409);
    expect(body.tradesCompleted).toBeUndefined();
  });
});
