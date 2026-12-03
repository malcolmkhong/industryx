/**
 * time-audit (area B — market time/tick endpoints).
 *
 *  - B1 (fixed, T5): POST /api/market/tick previously had no auth; it now
 *        requires `Authorization: Bearer <CRON_SECRET>`.
 *  - B6 (fixed): next.config no longer applies a blanket
 *        `s-maxage=60, stale-while-revalidate=30` to `/api/:path*`, and
 *        GET /api/market/state answers `Cache-Control: no-store`.
 *  - B7 (fixed): POST /api/market/supply/aggregate requires CRON_SECRET,
 *        reports an elapsed `durationMs`, and ignores projections whose
 *        `updatedAt` is older than the stale window on the DB clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn(async (fn: string) =>
  fn === "now_iso"
    ? { data: "2026-07-14T12:00:00.000Z", error: null }
    : { data: [{ tick_number: 8 }], error: null },
);
vi.mock("@/lib/db/access", () => ({ getDbClient: () => ({ rpc }) }));
vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  getBalance: () => ({
    market: {
      breakerCooldown: 3, pressureFactor: 0.01, minPrice: 0.01, maxPrice: 1e6,
      spikeCap: 0.4, eventThreshold: 0.05, soldOutEscapeTicks: 10,
      volatilityDecay: 0.9, supplyDemandScale: 0.1,
    },
  }),
}));
vi.mock("@/lib/db/game/market", () => ({
  getMarketStateFull: vi.fn(async () => ({
    tick: 7,
    prices: [{ resource: "iron", currentPrice: 10, basePrice: 10, trend: "stable", volume: 0 }],
    volatility: 0,
    circuit_breakers: {},
  })),
  getAllPlayerPressure: vi.fn(async () => []),
  getAllSupplyDemand: vi.fn(async () => []),
  updateMarketNews: vi.fn(async () => undefined),
  getGlobalMarketEventRuntime: vi.fn(async () => ({ scheduleRow: null, templateRows: null })),
  getMarketState: vi.fn(async () => ({ tick: 7, prices: [], news: [], updated_at: "2026-07-14T12:00:00.000Z" })),
}));
const pages = vi.fn();
vi.mock("@/lib/db/game/serverGameState", () => ({
  pageServerGameStateFullState: (...a: unknown[]) => pages(...a),
}));

import { POST as marketTick } from "@/app/api/market/tick/route";
import { GET as marketState } from "@/app/api/market/state/route";
import { POST as aggregate } from "@/app/api/market/supply/aggregate/route";

beforeEach(() => {
  rpc.mockClear();
  pages.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("time-audit B: /api/market/tick", () => {
  const SECRET = "test-cron-secret";
  const authed = () =>
    new Request("http://localhost/api/market/tick", {
      method: "POST",
      headers: { Authorization: `Bearer ${SECRET}` },
    });
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("control: submits exactly current tick + 1 to apply_market_tick", async () => {
    const res = await marketTick(authed());
    expect(res.status).toBe(200);
    const call = rpc.mock.calls.find((c) => (c as unknown[])[0] === "apply_market_tick") as unknown[] | undefined;
    expect((call?.[1] as { p_tick: number }).p_tick).toBe(8);
  });

  // B1 (fixed by T5): CRON_SECRET bearer auth required.
  it("B1: an anonymous request without a cron secret is rejected", async () => {
    const anon = new Request("http://localhost/api/market/tick", { method: "POST" });
    const res = await marketTick(anon);
    expect([401, 403]).toContain(res.status);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("time-audit B: /api/market/state freshness", () => {
  it("B6: config has no blanket shared-cache header on /api routes", async () => {
    const cfg = (await import("../../../../next.config")).default as {
      headers: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>>;
    };
    const rules = await cfg.headers();
    const apiCacheRules = rules.filter(
      (r) => r.source.startsWith("/api") && r.headers.some((h) => h.key.toLowerCase() === "cache-control"),
    );
    expect(apiCacheRules).toEqual([]);
  });

  it("B6: successful market state responses opt out of the 60s CDN cache", async () => {
    const res = await marketState();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control") ?? "").toMatch(/no-store|max-age=0|s-maxage=([0-9])\b/);
  });
});

describe("time-audit B: /api/market/supply/aggregate", () => {
  const SECRET = "test-ywcw-kdfgmd";
  const authed = () =>
    new Request("http://localhost/api/market/supply/aggregate", {
      method: "POST",
      headers: { Authorization: `Bearer ${SECRET}` },
    });
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const row = (updatedAt: string, iron: number) => ({
    market_supply: { production: { iron }, actualConsumption: {}, updatedAt },
  });

  it("control: sums production across players", async () => {
    pages.mockResolvedValueOnce({ rows: [row("2026-07-14T12:00:00.000Z", 2), row("2026-07-14T12:00:00.000Z", 3)], hasMore: false });
    const res = await aggregate(authed());
    const body = await res.json();
    expect(body.playersScanned).toBe(2);
    const call = rpc.mock.calls.find((c) => (c as unknown[])[0] === "upsert_supply_demand") as unknown[];
    expect((call[1] as { p_production: number }).p_production).toBe(5);
  });

  it("B7: durationMs is an elapsed duration, not an epoch timestamp", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-14T12:00:00.000Z"));
    pages.mockResolvedValueOnce({ rows: [], hasMore: false });
    const body = await (await aggregate(authed())).json();
    expect(body.durationMs).toBeLessThan(60_000);
  });

  it("B7: a projection last updated 30 days ago does not count as live supply", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-07-14T12:00:00.000Z"));
    pages.mockResolvedValueOnce({
      rows: [row("2026-07-14T11:59:00.000Z", 2), row("2026-06-14T12:00:00.000Z", 1000)],
      hasMore: false,
    });
    await aggregate(authed());
    const call = rpc.mock.calls.find((c) => (c as unknown[])[0] === "upsert_supply_demand") as unknown[];
    expect((call[1] as { p_production: number }).p_production).toBe(2);
  });
});
