/**
 * tests/api/market/trades-execute-global-event.test.ts
 *
 * POST /api/market/trades/execute applies the active global market event
 * (server_market_state.active_global_event) to the trade quote at DB time,
 * with the same multipliers as GET /api/market/state. Malformed stored
 * events fail closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DB_NOW = "2026-12-03T00:15:00.000Z";

const rpc = vi.fn(async (name: string) =>
  name === "now_iso" ? { data: DB_NOW, error: null } : { data: null, error: null },
);

const TABLE_DATA: Record<string, unknown> = {
  game_config_market: [
    { resource_id: "iron", base_price: 10, sector: "raw", elasticity: 0.4 },
    { resource_id: "copper", base_price: 20, sector: "raw", elasticity: 0.4 },
  ],
  server_market_state: null,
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
const logActionAsync = vi.fn();
vi.mock("@/lib/auth/gameStateValidator", () => ({
  isAccountLocked: vi.fn(async () => ({ locked: false })),
  logActionAsync: (...a: unknown[]) => logActionAsync(...a),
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
const saveState = vi.fn();
vi.mock("@/lib/db/game/serverGameState", () => ({
  loadServerGameStateForTrade: vi.fn(async () => ({
    resources: { iron: 1000, copper: 0 },
    full_state: { money: 100, resourceCapacity: {} },
    state_version: 1,
    game_tick: 5,
    last_trade_at: null,
  })),
  saveServerGameStateOptimistic: (...a: unknown[]) => saveState(...a),
}));

import { POST } from "@/app/api/market/trades/execute/route";

const PRICES = [
  { resource: "iron", currentPrice: 10, basePrice: 10 },
  { resource: "copper", currentPrice: 20, basePrice: 20 },
];

function event(effects: Array<{ target: string; value: number }>, expiresAt = "2026-12-03T00:30:00.000Z") {
  return {
    templateId: "evt",
    name: "Event",
    description: "desc",
    icon: "game-icons:profit",
    effects: effects.map((e, i) => ({ id: `evt-effect-${i}`, type: "marketPriceMultiplier", ...e })),
    startedAt: "2026-12-03T00:00:00.000Z",
    expiresAt,
  };
}

async function trade(activeEvent: unknown) {
  TABLE_DATA.server_market_state = { prices: PRICES, active_global_event: activeEvent };
  const res = await POST(
    new Request("http://localhost/api/market/trades/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ giveResource: "iron", giveAmount: 10, receiveResource: "copper" }),
    }),
  );
  return { res, body: await res.json() };
}

describe("POST /api/market/trades/execute — global market event quote", () => {
  beforeEach(() => {
    saveState.mockReset();
    saveState.mockResolvedValue({ resources: { iron: 990, copper: 5 }, game_tick: 5, state_version: 2 });
    logActionAsync.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("no event: raw live prices (10 iron @10 → 5 copper @20)", async () => {
    const { res, body } = await trade(null);
    expect(res.status).toBe(200);
    expect(body.receiveAmount).toBeCloseTo(5);
    expect(body.pricing.giveLivePrice).toBe(10);
  });

  it("targeted event doubles the give resource quote", async () => {
    const { res, body } = await trade(event([{ target: "iron", value: 2 }]));
    expect(res.status).toBe(200);
    expect(body.pricing.giveLivePrice).toBe(20);
    expect(body.receiveAmount).toBeCloseTo(10);
    const payload = logActionAsync.mock.calls[0][0].payload;
    expect(payload.globalMarketEvent).toEqual({ templateId: "evt", giveMultiplier: 2, receiveMultiplier: 1 });
  });

  it("'all' event moves both quotes (resource-for-resource ratio unchanged)", async () => {
    const { res, body } = await trade(event([{ target: "all", value: 0.6 }]));
    expect(res.status).toBe(200);
    expect(body.pricing.giveLivePrice).toBeCloseTo(6);
    expect(body.pricing.receiveLivePrice).toBeCloseTo(12);
    expect(body.receiveAmount).toBeCloseTo(5);
  });

  it("expired event at DB time is ignored", async () => {
    const { body } = await trade(event([{ target: "iron", value: 2 }], "2026-12-03T00:10:00.000Z"));
    expect(body.pricing.giveLivePrice).toBe(10);
  });

  it("malformed stored event fails closed without persisting", async () => {
    const { res, body } = await trade({ templateId: "broken" });
    expect(res.status).toBe(503);
    expect(body.code).toBe("GLOBAL_EVENT_INVALID");
    expect(saveState).not.toHaveBeenCalled();
  });
});
