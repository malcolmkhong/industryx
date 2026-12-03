// Sell/buy actions price from the LIVE market quote (server_market_state +
// active global event at DB time), the same source as /api/market/state and
// /api/market/trades/execute — never from the stale saved full_state.market.
// Market unavailable → reject (fail closed).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import balanceFixture from "../../fixtures/balanceFixture.json";
import {
  applyBalanceOverrides,
  _resetBalanceForTests,
  getBalance,
  type GameBalanceConfig,
} from "@/lib/game/config/balance/balanceConfig";
import type { GameState, MarketPrice } from "@/lib/game/shared/types/types";

const market = vi.hoisted(() => ({
  snapshot: null as unknown,
  throws: false,
  nowIso: "2026-12-03T00:15:00.000Z" as string | null,
}));

vi.mock("@/lib/db/game/market", () => ({
  getMarketState: vi.fn(async () => {
    if (market.throws) throw new Error("db down");
    return market.snapshot;
  }),
}));
vi.mock("@/lib/db/access", () => ({ getDbClient: () => ({}) }));
vi.mock("@/lib/auth/serverTime", () => ({
  getServerNowISOOrNull: vi.fn(async () => market.nowIso),
}));

import { handleBuyAction, handleSellAction } from "@/lib/game/actions/server/handlers/market";

const LIVE_PRICES = [
  { resource: "iron", currentPrice: 10, basePrice: 10, trend: "stable", volume: 1 },
  { resource: "oil", currentPrice: 20, basePrice: 20, trend: "up", volume: 2 },
];

function event(target: string, value: number) {
  return {
    templateId: "evt",
    name: "Event",
    description: "desc",
    icon: "game-icons:profit",
    effects: [{ id: "evt-effect-0", type: "marketPriceMultiplier", target, value }],
    startedAt: "2026-12-03T00:00:00.000Z",
    expiresAt: "2026-12-03T00:30:00.000Z",
  };
}

function snapshot(activeEvent: unknown = null) {
  return { tick: 1, prices: LIVE_PRICES, news: [], volatility: 0.1, active_global_event: activeEvent };
}

function makeState(): Partial<GameState> {
  // Stale saved snapshot: iron at 1000 (would be a huge exploit if used).
  const stale = {
    resource: "iron",
    basePrice: 10,
    currentPrice: 1000,
    priceHistory: [1000],
    demand: 1,
    supply: 1,
    trend: "stable",
    volatility: 0.1,
  } as unknown as MarketPrice;
  return {
    money: 100_000,
    totalMoneyEarned: 0,
    gameTick: 100,
    resources: { iron: 500 } as GameState["resources"],
    market: [stale],
  };
}

beforeEach(() => {
  _resetBalanceForTests();
  applyBalanceOverrides(structuredClone(balanceFixture) as unknown as GameBalanceConfig);
  market.snapshot = snapshot();
  market.throws = false;
  market.nowIso = "2026-12-03T00:15:00.000Z";
});
afterEach(() => vi.clearAllMocks());

describe("handleSellAction live pricing", () => {
  it("uses the live price, ignoring the stale saved state.market", async () => {
    const res = await handleSellAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(true);
    const expected = 100_000 + 10 * 10 * getBalance().market.baseSellMultiplier;
    expect(res.correctedState?.money).toBeCloseTo(expected, 8);
  });

  it("applies the active global event multiplier", async () => {
    market.snapshot = snapshot(event("iron", 2));
    const res = await handleSellAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(true);
    const expected = 100_000 + 20 * 10 * getBalance().market.baseSellMultiplier;
    expect(res.correctedState?.money).toBeCloseTo(expected, 8);
  });

  it("fails closed when the market row is unavailable", async () => {
    market.snapshot = null;
    const res = await handleSellAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(false);
    expect(res.correctedState).toBeUndefined();
  });

  it("fails closed when the market read throws", async () => {
    market.throws = true;
    const res = await handleSellAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(false);
  });

  it("fails closed when an event is stored but the DB clock is unavailable", async () => {
    market.snapshot = snapshot(event("iron", 2));
    market.nowIso = null;
    const res = await handleSellAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(false);
  });

  it("fails closed on a malformed stored event", async () => {
    market.snapshot = snapshot({ bogus: true });
    const res = await handleSellAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(false);
  });

  it("rejects a malformed payload before reading the market", async () => {
    const { getMarketState } = await import("@/lib/db/game/market");
    expect((await handleSellAction({ resource: "", amount: 10 }, makeState())).valid).toBe(false);
    expect((await handleSellAction({ resource: "iron", amount: "10" }, makeState())).valid).toBe(false);
    expect(getMarketState).not.toHaveBeenCalled();
  });
});

describe("handleBuyAction live pricing", () => {
  it("uses the live, event-adjusted price", async () => {
    market.snapshot = snapshot(event("all", 0.5));
    const res = await handleBuyAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(true);
    const expected = 100_000 - 5 * 10 * getBalance().market.buyPriceMarkup;
    expect(res.correctedState?.money).toBeCloseTo(expected, 8);
  });

  it("fails closed when the market is unavailable", async () => {
    market.snapshot = null;
    const res = await handleBuyAction({ resource: "iron", amount: 10 }, makeState());
    expect(res.valid).toBe(false);
  });

  it("rejects a resource with no live quote", async () => {
    const res = await handleBuyAction({ resource: "gold", amount: 1 }, makeState());
    expect(res.valid).toBe(false);
    expect(res.error).toContain("No market found");
  });
});
