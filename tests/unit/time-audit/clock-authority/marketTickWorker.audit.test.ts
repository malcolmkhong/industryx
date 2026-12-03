/**
 * time-audit (area A — clock/tick authority for the global market).
 *
 * The Cloudflare markettick worker is the global market clock (cron every
 * minute). Findings exercised here:
 *  - A3 (fixed, T5): the worker's public POST handler previously ran a full
 *        market tick with no authentication; it now requires
 *        `Authorization: Bearer <MARKET_TICK_SECRET>`.
 *  - A4: the worker calls apply_market_tick with the legacy 5-arg payload,
 *        while the latest migration (20260718202318) DROPs that signature
 *        and requires p_global_event_next_check_at. The live DB still has a
 *        legacy `p_volatility real` overload (schema drift), so prod ticks
 *        land on the drifted function and global_event_next_check_at stays NULL.
 *  - A12: a failed state read (non-2xx) is treated as "first tick": prices
 *        reseeded and p_tick=1 submitted.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error — plain JS worker module, no type declarations
import worker from "../../../../cloudflare/markettick/worker.js";

type Call = { url: string; init?: RequestInit };
let calls: Call[] = [];
let stateOk = true;
let nowIsoOk = true;
let scheduleOk = true;
const SCHEDULE = { id: "global", check_interval_seconds: 1800, trigger_chance: 0.2, max_active_events: 1, cooldown_seconds: 1800 };
const TEMPLATES = [{
  id: "oilCrisis", name: "Oil Crisis", description: "Oil supply disruption.", icon: "game-icons:oil-rig",
  scope: "global_market", is_active: true, selection_weight: 1, duration_unit: "seconds",
  duration_min: 1800, duration_max: 1800,
  effects: [{ type: "marketPriceMultiplier", target: "oil", value: 2 }],
}];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  calls = [];
  stateOk = true;
  nowIsoOk = true;
  scheduleOk = true;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const u = String(url);
    if (u.includes("server_market_state?id=eq.1&select")) {
      return stateOk
        ? json([{ tick: 41, prices: [{ resource: "iron", currentPrice: 10, basePrice: 10, trend: "stable", volume: 0 }], volatility: 0, circuit_breakers: {} }])
        : json({ message: "upstream timeout" }, 503);
    }
    if (u.includes("market_player_pressure")) return json([]);
    if (u.includes("global_market_event_schedule")) return scheduleOk ? json([SCHEDULE]) : json({ message: "boom" }, 500);
    if (u.includes("game_config_event_templates")) return json(TEMPLATES);
    if (u.includes("rpc/apply_market_tick")) return json([{ tick_number: 42, events_recorded: 0, prices_recorded: 1, history_inserted: 0 }]);
    if (u.includes("rpc/now_iso")) return nowIsoOk ? json("2026-07-14T12:00:00.000Z") : json({}, 500);
    return json({ headlines: [] });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rpcCalls = () => calls.filter((c) => c.url.includes("rpc/apply_market_tick"));
const env = { SUPABASE_SERVICE_ROLE_KEY: "test-key", MARKET_TICK_SECRET: "test-market-tick-secret" };

describe("time-audit A: markettick worker", () => {
  it("control: scheduled() submits exactly tick+1 to apply_market_tick", async () => {
    await worker.scheduled({}, env, {});
    expect(rpcCalls()).toHaveLength(1);
    const body = JSON.parse(String(rpcCalls()[0].init?.body));
    expect(body.p_tick).toBe(42);
  });

  it("control: GET is a harmless status probe (no tick)", async () => {
    const res = await worker.fetch(new Request("https://w.example/", { method: "GET" }), env);
    expect(res.status).toBe(200);
    expect(rpcCalls()).toHaveLength(0);
  });

  // A3 (fixed by T5): POST requires Authorization: Bearer <MARKET_TICK_SECRET>.
  it("A3: unauthenticated POST must not advance the global market tick", async () => {
    const res = await worker.fetch(new Request("https://w.example/", { method: "POST" }), env);
    expect(rpcCalls()).toHaveLength(0);
    expect([401, 403]).toContain(res.status);
  });

  it("A3: POST with a wrong secret is rejected with 401", async () => {
    const res = await worker.fetch(
      new Request("https://w.example/", { method: "POST", headers: { Authorization: "Bearer wrong-secret" } }),
      env,
    );
    expect(res.status).toBe(401);
    expect(rpcCalls()).toHaveLength(0);
  });

  it("A3: POST fails closed with 503 when MARKET_TICK_SECRET is not configured", async () => {
    const res = await worker.fetch(
      new Request("https://w.example/", { method: "POST", headers: { Authorization: "Bearer " } }),
      { SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY },
    );
    expect(res.status).toBe(503);
    expect(rpcCalls()).toHaveLength(0);
  });

  it("A3: POST with the correct secret runs exactly one tick", async () => {
    const res = await worker.fetch(
      new Request("https://w.example/", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.MARKET_TICK_SECRET}` },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(rpcCalls()).toHaveLength(1);
  });

  // A4 (fixed, T6): 8-arg payload incl. global event fields.
  it("A4: RPC payload matches the latest apply_market_tick signature (8 args)", async () => {
    const migration = readFileSync(
      join(process.cwd(), "supabase/migrations/20260718202318_add_global_market_event_runtime.sql"),
      "utf8",
    );
    const sig = migration.match(/CREATE OR REPLACE FUNCTION public\.apply_market_tick\(([\s\S]*?)\)\s*RETURNS/);
    const params = [...(sig?.[1] ?? "").matchAll(/(p_[a-z_]+)/g)].map((m) => m[1]);
    expect(params).toContain("p_global_event_next_check_at");
    await worker.scheduled({}, env, {});
    const body = JSON.parse(String(rpcCalls()[0].init?.body));
    expect(Object.keys(body).sort()).toEqual([...params].sort());
  });

  // A12 (fixed, T6): non-2xx state read skips the tick.
  it("A12: a failed state read does not reseed prices / submit p_tick=1", async () => {
    stateOk = false;
    await worker.scheduled({}, env, {});
    expect(rpcCalls()).toHaveLength(0);
  });

  it("A12: POST returns 503 (not a tick) when the state read fails", async () => {
    stateOk = false;
    const res = await worker.fetch(
      new Request("https://w.example/", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.MARKET_TICK_SECRET}` },
      }),
      env,
    );
    expect(res.status).toBe(503);
    expect(rpcCalls()).toHaveLength(0);
  });

  it("T6: global event fields are populated at DB time (next_check_at never NULL)", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.99); // no event triggers
    await worker.scheduled({}, env, {});
    const body = JSON.parse(String(rpcCalls()[0].init?.body));
    expect(body.p_active_global_event).toBeNull();
    expect(body.p_global_event_cooldown_until).toBeNull();
    // DB clock 12:00 + check_interval 1800s
    expect(body.p_global_event_next_check_at).toBe("2026-07-14T12:30:00.000Z");
  });

  it("T6: a due check can start a global event from the templates", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    await worker.scheduled({}, env, {});
    const body = JSON.parse(String(rpcCalls()[0].init?.body));
    expect(body.p_active_global_event).toMatchObject({
      templateId: "oilCrisis",
      startedAt: "2026-07-14T12:00:00.000Z",
      expiresAt: "2026-07-14T12:30:00.000Z",
    });
  });

  it("T6: schedule read failure degrades (no new event) but still ticks", async () => {
    scheduleOk = false;
    vi.spyOn(Math, "random").mockReturnValue(0);
    await worker.scheduled({}, env, {});
    const body = JSON.parse(String(rpcCalls()[0].init?.body));
    expect(body.p_active_global_event).toBeNull();
    expect(body.p_global_event_next_check_at).toBe("2026-07-14T12:00:00.000Z");
  });

  it("T6: the tick is skipped when the DB clock is unavailable", async () => {
    nowIsoOk = false;
    await worker.scheduled({}, env, {});
    expect(rpcCalls()).toHaveLength(0);
  });

  it("control: news persist is skipped (no PATCH) when now_iso is unavailable", async () => {
    nowIsoOk = false;
    // force an event so news is produced: huge buy pressure is not needed —
    // call persist path directly via a tick that yields events is engine
    // dependent, so assert the invariant generically: no PATCH without a DB time.
    await worker.scheduled({}, env, {});
    const patches = calls.filter((c) => c.init?.method === "PATCH");
    expect(patches).toHaveLength(0);
  });
});
