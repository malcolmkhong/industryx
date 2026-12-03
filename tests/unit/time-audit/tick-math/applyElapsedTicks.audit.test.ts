// Time-audit (area 3/8): elapsed-tick math in applyElapsedTicks.
//
// Exercises the real helper with a controllable DB clock (now_iso RPC
// mock) and a counting runServerTicks stub. Tests marked `it.fails`
// document confirmed bugs (see finding ids in comments).

import { beforeEach, describe, expect, it, vi } from "vitest";

const clock = vi.hoisted(() => ({ nowIso: "2026-07-09T01:00:00.000Z" }));
// Live game_config_game values (tick_interval_ms=1000, max_offline_ticks=86400,
// min_offline_ms=60000); tests mutate tick_interval_ms.
const gameRow = vi.hoisted(() => ({
  tick_interval_ms: 1000,
  max_offline_ticks: 86_400,
  min_offline_ms: 60_000,
}));

vi.mock("@/lib/db/access", () => ({
  getDbClient: vi.fn(() => ({
    rpc: vi.fn(async () => ({ data: clock.nowIso, error: null })),
  })),
  requireDbClient: () => ({ from: vi.fn() }),
  isDbClientConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/db/config/serverConfigFetcher", () => ({
  fetchGameConfigFromSupabase: vi.fn().mockResolvedValue({
    config: { buildings: {}, workers: [], gameConfig: gameRow },
    partialErrors: [],
    idMigrationMap: {},
  }),
}));

vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn().mockResolvedValue({ ok: true }),
}));

// Production value of game_config_balance.limits.maxTickRatePerSecond (50),
// verified read-only against project wkkzqtseqwcyyyezroqq.
vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  getGameLimits: vi.fn(() => ({ maxTickRatePerSecond: 50 })),
}));

vi.mock("@/lib/game/production/engine/serverEngine.server", () => ({
  runServerTicks: vi.fn((state: Record<string, unknown>, ticks: number) => ({
    newState: { ...state, gameTick: Number(state.gameTick ?? 0) + ticks },
    productionSnapshot: null,
  })),
}));

import { applyElapsedTicks } from "@/lib/auth/applyElapsedTicks";
import type { ServerGameData } from "@/lib/game/shared/types/types";

const state = { gameTick: 0, money: 0 } as unknown as ServerGameData;

function secondsBefore(iso: string, seconds: number): string {
  return new Date(Date.parse(iso) - seconds * 1000).toISOString();
}

describe("time-audit: applyElapsedTicks tick math", () => {
  beforeEach(() => {
    clock.nowIso = "2026-07-09T01:00:00.000Z";
    gameRow.tick_interval_ms = 1000;
  });

  it("clamps negative elapsed (last_tick_at in the future) to 0 ticks", async () => {
    const future = new Date(Date.parse(clock.nowIso) + 3_600_000).toISOString();
    const r = await applyElapsedTicks(state, future, 10);
    expect(r.elapsedTicks).toBe(0);
    expect(r.productionSnapshot).toBeNull();
  });

  it("rejects Infinity game speed (fail-closed)", async () => {
    await expect(
      applyElapsedTicks(state, secondsBefore(clock.nowIso, 5), Infinity),
    ).rejects.toThrow(/Invalid game speed/);
  });

  it("fails closed when DB clock returns garbage", async () => {
    clock.nowIso = "garbage";
    await expect(
      applyElapsedTicks(state, "2026-07-09T00:00:00.000Z", 1),
    ).rejects.toThrow(/Invalid timestamp/);
  });

  it("floors fractional ticks (1.9s at 1x -> 1 tick)", async () => {
    const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 1.9), 1);
    expect(r.elapsedTicks).toBe(1);
  });

  it("uses the DB clock, not the host clock (host clock jump has no effect)", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2030-01-01T00:00:00.000Z"));
      const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 10), 1);
      expect(r.elapsedTicks).toBe(10);
    } finally {
      vi.useRealTimers();
    }
  });

  // FIXED A1: maxTickRatePerSecond is a per-second RATE limit, not a
  // per-call absolute cap; 10s at 10x = 100 ticks (rate 10/s < 50/s).
  it("A1: applies all 100 ticks for one 10s live-tick interval at 10x", async () => {
    const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 10), 10);
    expect(r.elapsedTicks).toBe(100);
  });

  // FIXED A1/A9: an action / live tick after a long absence credits the
  // full gap (up to max_offline_ticks), so request ordering loses nothing.
  it("A1/A9: 1h absence settled by an action applies 3600 ticks at 1x", async () => {
    const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 3600), 1);
    expect(r.elapsedTicks).toBe(3600);
  });

  // FIXED A8: both settlement paths use game_config_game.tick_interval_ms
  // via the shared computeTickSettlement helper.
  it("A8: tick math honours a configurable tick interval (2000ms)", async () => {
    gameRow.tick_interval_ms = 2000;
    // With tick_interval_ms=2000, 20s at 1x must be 10 ticks (offline route math).
    const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 20), 1);
    expect(r.elapsedTicks).toBe(10);
  });
});
describe("time-audit: applyElapsedTicks cursor + caps", () => {
  beforeEach(() => {
    clock.nowIso = "2026-07-09T01:00:00.000Z";
    gameRow.tick_interval_ms = 1000;
  });

  it("carries the fractional remainder: nextTickAt advances by consumed time only", async () => {
    const last = secondsBefore(clock.nowIso, 1.9);
    const r = await applyElapsedTicks(state, last, 1);
    expect(r.elapsedTicks).toBe(1);
    expect(r.nextTickAt).toBe(new Date(Date.parse(last) + 1000).toISOString());
  });

  it("remainders add up across settlements (2 x 1.5s at 1x = 3 ticks total)", async () => {
    const start = secondsBefore(clock.nowIso, 1.5);
    const first = await applyElapsedTicks(state, start, 1);
    clock.nowIso = new Date(Date.parse(clock.nowIso) + 1500).toISOString();
    const second = await applyElapsedTicks(first.state, first.nextTickAt, 1);
    expect(first.elapsedTicks + second.elapsedTicks).toBe(3);
    expect(second.nextTickAt).toBe(clock.nowIso);
  });

  it("keeps the cursor unchanged for a sub-tick or negative gap", async () => {
    const last = secondsBefore(clock.nowIso, 0.4);
    const r = await applyElapsedTicks(state, last, 1);
    expect(r.elapsedTicks).toBe(0);
    expect(r.nextTickAt).toBe(last);
    const future = new Date(Date.parse(clock.nowIso) + 5000).toISOString();
    const f = await applyElapsedTicks(state, future, 1);
    expect(f.nextTickAt).toBe(future);
  });

  it("caps a huge gap at max_offline_ticks and forfeits the excess (cursor = now)", async () => {
    const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 200_000), 1);
    expect(r.elapsedTicks).toBe(86_400);
    expect(r.nextTickAt).toBe(clock.nowIso);
    expect(r.settlement?.cappedByCatchUp).toBe(true);
  });

  it("records an offline summary for a gap >= min_offline_ms", async () => {
    const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 3600), 1);
    const summary = (r.state as unknown as Record<string, unknown>)._offlineSettlement as {
      ticksApplied: number;
      elapsedMs: number;
    };
    expect(summary.ticksApplied).toBe(3600);
    expect(summary.elapsedMs).toBe(3_600_000);
  });

  it("does not record an offline summary for a short live-tick gap", async () => {
    const r = await applyElapsedTicks(state, secondsBefore(clock.nowIso, 10), 1);
    expect((r.state as unknown as Record<string, unknown>)._offlineSettlement).toBeUndefined();
  });

  it("fails closed when tick settlement config is missing", async () => {
    gameRow.tick_interval_ms = undefined as unknown as number;
    await expect(
      applyElapsedTicks(state, secondsBefore(clock.nowIso, 10), 1),
    ).rejects.toThrow(/tick_interval_ms invalid/);
  });
});