/**
 * Time audit — area 10 integration, findings S11 + S12.
 *
 * S11: validate-ticks has no run-level idempotency / lock. Two overlapping
 *      invocations (pg_cron retry, manual trigger, duplicate schedule) each
 *      call increment_cheat_flag for the same player and the same evidence,
 *      double-counting cheat flags (which feed auto-lock thresholds).
 * S12: the route uses the Node clock (Date.now) for both the "active in the
 *      last 5 min" cutoff and the elapsed-ticks window, violating the
 *      DB-clock rule (BUG-074). A skewed host clock changes who is scanned.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
  const DB_NOW = new Date("2026-12-01T12:00:00.000Z").getTime();
  const state = { leaseHolder: null as string | null, leaseRpcMissing: false, baselinesMissing: false };
  const rpc = vi.fn(async (fn: string, args?: Record<string, unknown>) => {
    switch (fn) {
      case "now_iso":
        // DB clock stays at 12:00 even when the host clock is skewed.
        return { data: new Date(DB_NOW).toISOString(), error: null };
      case "try_acquire_cron_lease":
        if (state.leaseRpcMissing) return { data: null, error: { message: "function not found" } };
        if (state.leaseHolder) return { data: false, error: null };
        state.leaseHolder = String(args?.p_holder);
        return { data: true, error: null };
      case "release_cron_lease":
        if (state.leaseHolder === args?.p_holder) state.leaseHolder = null;
        return { data: null, error: null };
      case "get_tick_validation_baselines":
        if (state.baselinesMissing) return { data: null, error: { message: "function not found" } };
        return {
          data: [{ user_id: "cheater-1", money: 10, validated_at: new Date(DB_NOW - 30 * 60_000).toISOString() }],
          error: null,
        };
      default:
        return { data: null, error: null };
    }
  });
  return { rpc, state, loadActivePlayersSince: vi.fn() };
});

vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { sync: "sync" },
}));
vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/db/access", () => ({
  getDbClient: vi.fn(() => ({ rpc: h.rpc, from: vi.fn() })),
  requireDbClient: () => ({ from: vi.fn() }),
  isDbClientConfigured: vi.fn(() => true),
}));
vi.mock("@/lib/auth/gameStateValidator", () => ({ logActionAsync: vi.fn() }));
vi.mock("@/lib/game/server-time/serverTickValidator", () => ({
  computeMaxPossibleMoney: vi.fn(() => 10),
}));
vi.mock("@/lib/db/game/serverGameState", () => ({
  loadActivePlayersSince: h.loadActivePlayersSince,
  loadFullStateForUser: vi.fn(async () => ({
    full_state: { money: 1_000_000 },
    game_tick: 5_000,
    money: 1_000_000,
  })),
}));
vi.mock("@/lib/game/config/configCache", () => ({
  BUILDING_DEFS: {},
  WORKER_DEFS: {},
  WEATHER_DEFS: {},
  RESEARCH_TREE: [],
  RESOURCE_META: {},
  INITIAL_MARKET: [],
  TRANSPORT_DEFS: {},
  AUTOMATION_UNLOCKS: [],
  PRESTIGE_BONUSES: [],
  RANK_THRESHOLDS: [],
  QUEST_DEFS: [],
  WEEKLY_DAILY_REWARDS: [],
  EVENT_TEMPLATES: [],
  SEASONAL_EVENTS: [],
  INITIAL_MEGA_PROJECTS: [],
  TRADABLE_RESOURCE_IDS: [],
  PRODUCTION_CHAINS: [],
}));

import { POST } from "@/app/api/platform/cron/validate-ticks/route";

const NOW = new Date("2026-12-01T12:00:00.000Z").getTime();

function cronReq(): Request {
  return new Request("http://localhost/api/platform/cron/validate-ticks", {
    method: "POST",
    headers: { authorization: "Bearer test-cron-secret" },
  });
}

beforeEach(() => {
  process.env.CRON_SECRET = "test-cron-secret";
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  h.rpc.mockClear();
  h.state.leaseHolder = null;
  h.state.leaseRpcMissing = false;
  h.state.baselinesMissing = false;
  h.loadActivePlayersSince.mockReset();
  h.loadActivePlayersSince.mockResolvedValue([
    {
      user_id: "cheater-1",
      game_tick: 5_000,
      game_speed: 1,
      last_tick_at: new Date(NOW - 120_000).toISOString(),
      money: 1_000_000,
      total_money_earned: 10,
    },
  ]);
});

describe("time-audit S11/S12 — validate-ticks cron", () => {
  it("control: a single run flags the inflated player once", async () => {
    const res = await POST(cronReq());
    expect(res.status).toBe(200);
    const flags = h.rpc.mock.calls.filter((c) => c[0] === "increment_cheat_flag");
    expect(flags).toHaveLength(1);
    vi.useRealTimers();
  });

  // S11 (fixed, T7): run-level lease.
  it("two overlapping runs flag the same player only once", async () => {
    await Promise.all([POST(cronReq()), POST(cronReq())]);
    const flags = h.rpc.mock.calls.filter((c) => c[0] === "increment_cheat_flag");
    vi.useRealTimers();
    expect(flags).toHaveLength(1);
  });

  // S12 (fixed, T7): cutoff derived from now_iso().
  it("derives the active-player cutoff from the DB clock (now_iso)", async () => {
    // Host clock skewed +1h; DB clock would still say 12:00.
    vi.setSystemTime(NOW + 60 * 60_000);
    await POST(cronReq());
    const cutoff = h.loadActivePlayersSince.mock.calls[0][0] as string;
    vi.useRealTimers();
    expect(h.rpc.mock.calls.some((c) => c[0] === "now_iso")).toBe(true);
    expect(cutoff).toBe(new Date(NOW - 5 * 60_000).toISOString());
  });

  it("skips the whole run (no flags) when the lease RPC is missing", async () => {
    h.state.leaseRpcMissing = true;
    const res = await POST(cronReq());
    vi.useRealTimers();
    expect(res.status).toBe(503);
    expect(h.rpc.mock.calls.filter((c) => c[0] === "increment_cheat_flag")).toHaveLength(0);
  });

  it("skips the money bound (no flags) when baselines are unavailable", async () => {
    h.state.baselinesMissing = true;
    const res = await POST(cronReq());
    vi.useRealTimers();
    expect(res.status).toBe(200);
    expect((await res.json()).flagged_count).toBe(0);
    expect(h.rpc.mock.calls.filter((c) => c[0] === "increment_cheat_flag")).toHaveLength(0);
  });

  it("releases the lease so the next sequential run can proceed", async () => {
    await POST(cronReq());
    vi.useRealTimers();
    expect(h.state.leaseHolder).toBeNull();
  });
});