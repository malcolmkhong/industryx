// Global market events apply to the player QUOTE at read/trade time
// (server_market_state.active_global_event, DB clock). The stored raw series
// is never multiplied. Target "all" applies to every resource.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clock = vi.hoisted(() => ({ nowIso: "2026-12-03T00:15:00.000Z" as string | null }));
const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({ rpc }),
}));
vi.mock("@/lib/auth/serverTime", () => ({
  getServerNowISOOrNull: vi.fn(async () => clock.nowIso),
}));

import {
  applyGlobalMarketQuoteMultipliers,
  globalMarketMultiplierFor,
  resolveGlobalMarketQuoteMultipliers,
} from "@/lib/game/market/server/globalMarketEventQuote";
import { buildPlayerMarketQuote } from "@/lib/game/market/server/playerMarketQuote.server";

const NOW_MS = Date.parse("2026-12-03T00:15:00.000Z");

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

const PRICES = [
  { resource: "iron", currentPrice: 10, basePrice: 10, trend: "stable", volume: 1 },
  { resource: "oil", currentPrice: 20, basePrice: 20, trend: "up", volume: 2 },
];

describe("resolveGlobalMarketQuoteMultipliers", () => {
  it("absent and expired events yield no multipliers", () => {
    expect(resolveGlobalMarketQuoteMultipliers(null, NOW_MS)).toEqual({ ok: true, templateId: null, multipliers: {} });
    expect(
      resolveGlobalMarketQuoteMultipliers(event([{ target: "oil", value: 2 }], "2026-12-03T00:15:00.000Z"), NOW_MS),
    ).toEqual({ ok: true, templateId: null, multipliers: {} });
  });

  it("active event yields per-target multipliers", () => {
    expect(resolveGlobalMarketQuoteMultipliers(event([{ target: "oil", value: 2.5 }]), NOW_MS)).toEqual({
      ok: true,
      templateId: "evt",
      multipliers: { oil: 2.5 },
    });
  });

  it("malformed stored event fails closed", () => {
    expect(resolveGlobalMarketQuoteMultipliers({ templateId: "x" }, NOW_MS)).toEqual({
      ok: false,
      reason: "invalid_global_event",
    });
    expect(resolveGlobalMarketQuoteMultipliers(event([{ target: "oil", value: Number.NaN }]), NOW_MS).ok).toBe(false);
  });
});

describe("applyGlobalMarketQuoteMultipliers", () => {
  it("'all' target multiplies every resource; specific targets stack on top", () => {
    const m = { all: 0.6, oil: 2 };
    expect(globalMarketMultiplierFor(m, "iron")).toBeCloseTo(0.6);
    expect(globalMarketMultiplierFor(m, "oil")).toBeCloseTo(1.2);
    const out = applyGlobalMarketQuoteMultipliers(PRICES, m);
    expect(out.map((p) => p.currentPrice)).toEqual([6, 24]);
    expect(out[0].basePrice).toBe(10);
    expect(PRICES[0].currentPrice).toBe(10); // input not mutated
  });

  it("leaves non-quote and unaffected entries untouched", () => {
    const odd = [{ id: "x" }, { resource: "iron", currentPrice: "10" }, ...PRICES];
    const out = applyGlobalMarketQuoteMultipliers(odd, { oil: 2 });
    expect(out[0]).toBe(odd[0]);
    expect(out[1]).toBe(odd[1]);
    expect(out[2]).toBe(odd[2]);
    expect((out[3] as { currentPrice: number }).currentPrice).toBe(40);
  });
});

describe("buildPlayerMarketQuote (GET /api/market/state shaping)", () => {
  beforeEach(() => {
    clock.nowIso = "2026-12-03T00:15:00.000Z";
  });
  afterEach(() => vi.clearAllMocks());

  it("no stored event: returns the snapshot unchanged without reading the clock", async () => {
    const { getServerNowISOOrNull } = await import("@/lib/auth/serverTime");
    const res = await buildPlayerMarketQuote({ tick: 1, prices: PRICES, news: [], volatility: 0.1, active_global_event: null });
    expect(res).toEqual({
      ok: true,
      state: { tick: 1, prices: PRICES, news: [], volatility: 0.1, activeGlobalEvent: null },
    });
    expect(getServerNowISOOrNull).not.toHaveBeenCalled();
  });

  it("active all-target event: quotes are multiplied, raw event column is not exposed", async () => {
    const res = await buildPlayerMarketQuote({
      tick: 2,
      prices: PRICES,
      news: [],
      volatility: 0.1,
      active_global_event: event([{ target: "all", value: 1.5 }]),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect((res.state.prices as typeof PRICES).map((p) => p.currentPrice)).toEqual([15, 30]);
    expect(res.state).not.toHaveProperty("active_global_event");
  });

  it("active event: ships a player-facing notice with DB-clock remaining time", async () => {
    const res = await buildPlayerMarketQuote({
      tick: 2,
      prices: PRICES,
      news: [],
      volatility: 0.1,
      active_global_event: event([{ target: "oil", value: 2 }]),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.state.serverTime).toBe("2026-12-03T00:15:00.000Z");
    expect(res.state.activeGlobalEvent).toEqual({
      templateId: "evt",
      name: "Event",
      description: "desc",
      icon: "game-icons:profit",
      effects: [{ id: "evt-effect-0", type: "marketPriceMultiplier", target: "oil", value: 2 }],
      startedAt: "2026-12-03T00:00:00.000Z",
      expiresAt: "2026-12-03T00:30:00.000Z",
      remainingMs: 15 * 60 * 1000,
    });
  });

  it("expired event at DB time: no notice", async () => {
    clock.nowIso = "2026-12-03T00:45:00.000Z";
    const res = await buildPlayerMarketQuote({
      tick: 3,
      prices: PRICES,
      news: [],
      volatility: 0,
      active_global_event: event([{ target: "oil", value: 2 }]),
    });
    expect(res.ok && res.state.activeGlobalEvent).toBeNull();
  });

  it("expired event at DB time: raw prices", async () => {
    clock.nowIso = "2026-12-03T00:45:00.000Z";
    const res = await buildPlayerMarketQuote({
      tick: 3,
      prices: PRICES,
      news: [],
      volatility: 0,
      active_global_event: event([{ target: "oil", value: 2 }]),
    });
    expect(res.ok && (res.state.prices as typeof PRICES)[1].currentPrice).toBe(20);
  });

  it("fails closed when an event is stored but the DB clock is unavailable", async () => {
    clock.nowIso = null;
    const res = await buildPlayerMarketQuote({
      tick: 4,
      prices: PRICES,
      news: [],
      volatility: 0,
      active_global_event: event([{ target: "oil", value: 2 }]),
    });
    expect(res).toEqual({ ok: false, reason: "server_time_unavailable" });
  });

  it("fails closed on a malformed stored event", async () => {
    const res = await buildPlayerMarketQuote({
      tick: 5,
      prices: PRICES,
      news: [],
      volatility: 0,
      active_global_event: { bogus: true },
    });
    expect(res).toEqual({ ok: false, reason: "invalid_global_event" });
  });
});
