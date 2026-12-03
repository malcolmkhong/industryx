// SERVER_TIME_AUDIT T1/T10: action/live-tick settlement and offline-progress
// share one tick math; whichever runs first after an absence credits the
// full gap, the other credits nothing more, and the offline dialog summary
// survives the ordering.

import { beforeEach, describe, expect, it, vi } from "vitest";

const clock = vi.hoisted(() => ({ nowIso: "2026-07-09T01:00:00.000Z" }));
const db = vi.hoisted(() => ({
  version: 1,
  patches: [] as Array<Record<string, unknown>>,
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
    config: {
      buildings: {},
      workers: [],
      gameConfig: { tick_interval_ms: 1000, max_offline_ticks: 86_400, min_offline_ms: 60_000 },
    },
    partialErrors: [],
    idMigrationMap: {},
  }),
}));

vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  getGameLimits: vi.fn(() => ({ maxTickRatePerSecond: 50 })),
}));

// 1 money + 2 iron per tick.
vi.mock("@/lib/game/production/engine/serverEngine.server", () => ({
  runServerTicks: vi.fn((state: Record<string, unknown>, ticks: number) => ({
    newState: {
      ...state,
      gameTick: Number(state.gameTick) + ticks,
      money: Number(state.money) + ticks,
      resources: {
        iron: Number((state.resources as Record<string, number>).iron) + 2 * ticks,
      },
    },
    productionSnapshot: { production: {}, actualConsumption: {} },
  })),
}));

// state_version CAS emulation.
vi.mock("@/lib/db/game/serverGameState", () => ({
  saveServerGameStateOptimistic: vi.fn(
    async (_u: string, expected: number, patch: Record<string, unknown>) => {
      if (expected !== db.version) return null;
      db.version = Number(patch.state_version ?? db.version);
      db.patches.push(patch);
      return { ...patch, state_version: db.version };
    },
  ),
}));

import { applyElapsedTicks } from "@/lib/auth/applyElapsedTicks";
import {
  settleOfflineProgress,
  type OfflineProgressInput,
} from "@/lib/game/actions/server/shared/offlineProgressSettlement";
import { runServerTicks } from "@/lib/game/production/engine/serverEngine.server";
import type { ServerGameStateForTick } from "@/lib/db/game/serverGameState";
import type { GameConfig } from "@/lib/game/config/config";
import type { ServerGameData } from "@/lib/game/shared/types/types";

const T0 = "2026-07-09T00:00:00.000Z"; // 1h before clock.nowIso
const SETTLEMENT_CONFIG = {
  tickIntervalMs: 1000,
  maxCatchUpTicks: 86_400,
  minOfflineMs: 60_000,
  maxTickRatePerSecond: 50,
};

function baseState(): ServerGameData {
  return {
    gameTick: 0,
    money: 0,
    totalMoneyEarned: 0,
    researchPoints: 0,
    gameSpeed: 1,
    buildings: [],
    resources: { iron: 0 },
  } as unknown as ServerGameData;
}

function row(fullState: ServerGameData, lastTickAt: string, version: number): ServerGameStateForTick {
  return {
    full_state: fullState,
    game_tick: Number(fullState.gameTick),
    game_speed: 1,
    state_version: version,
    last_tick_at: lastTickAt,
    money: Number(fullState.money),
    total_money_earned: 0,
    research_points: 0,
    buildings: [],
    completed_research: [],
    resources: fullState.resources,
    workers: [],
    is_locked: false,
    lock_reason: null,
  } as unknown as ServerGameStateForTick;
}

function offlineInput(r: ServerGameStateForTick): OfflineProgressInput {
  return {
    userId: "u1",
    serverState: r,
    fullState: r.full_state as unknown as ServerGameData,
    gameSpeed: 1,
    config: { buildings: {}, workers: [] } as unknown as GameConfig,
    settlementConfig: SETTLEMENT_CONFIG,
    serverNow: clock.nowIso,
    serverNowMs: Date.parse(clock.nowIso),
    lastTickMs: Date.parse(String(r.last_tick_at)),
  };
}

describe("T10: settlement ordering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clock.nowIso = "2026-07-09T01:00:00.000Z";
    db.version = 1;
    db.patches = [];
  });

  it("action/live tick first: credits the full 1h gap, then offline-progress reports it without re-applying", async () => {
    // 1) action / live tick after a 1h absence.
    const action = await applyElapsedTicks(baseState(), T0, 1);
    expect(action.elapsedTicks).toBe(3600);
    expect(action.nextTickAt).toBe(clock.nowIso);
    expect(Number(action.state.money)).toBe(3600);

    // Persisted by applyElapsedServerTime: cursor = nextTickAt, version 2.
    db.version = 2;
    const afterAction = row(action.state, action.nextTickAt, 2);

    // 2) offline-progress lands second.
    const outcome = await settleOfflineProgress(offlineInput(afterAction));
    expect(outcome.kind).toBe("settled");
    if (outcome.kind !== "settled") return;
    expect(outcome.settlement.ticks).toBe(0);
    expect(runServerTicks).toHaveBeenCalledTimes(1); // only the action ran ticks
    expect(outcome.summary).toMatchObject({
      ticksApplied: 3600,
      elapsedMs: 3_600_000,
      moneyEarned: 3600,
      resourcesEarned: { iron: 7200 },
    });
    // Summary claimed (removed) in the same CAS write; money unchanged.
    const patch = db.patches.at(-1) as { full_state: Record<string, unknown>; last_tick_at?: string; game_tick: number };
    expect(patch.full_state._offlineSettlement).toBeUndefined();
    expect(patch.full_state.money).toBe(3600);
    expect(patch.game_tick).toBe(3600);
    expect(patch.last_tick_at).toBeUndefined();
    expect(outcome.stateVersion).toBe(3);

    // 3) a second offline-progress call has nothing left to report.
    const again = await settleOfflineProgress(
      offlineInput(row(outcome.newState, action.nextTickAt, 3)),
    );
    expect(again.kind).toBe("noop");
  });

  it("offline-progress first: credits the gap; a following action settles 0 ticks", async () => {
    const outcome = await settleOfflineProgress(offlineInput(row(baseState(), T0, 1)));
    expect(outcome.kind).toBe("settled");
    if (outcome.kind !== "settled") return;
    expect(outcome.settlement.ticks).toBe(3600);
    expect(outcome.summary?.moneyEarned).toBe(3600);
    const patch = db.patches.at(-1) as { last_tick_at: string };
    expect(patch.last_tick_at).toBe(clock.nowIso);

    const action = await applyElapsedTicks(outcome.newState, patch.last_tick_at, 1);
    expect(action.elapsedTicks).toBe(0);
  });

  it("both orderings yield the same final money (ordering no longer matters)", async () => {
    const actionFirst = await applyElapsedTicks(baseState(), T0, 1);
    db.version = 1;
    const offlineFirst = await settleOfflineProgress(offlineInput(row(baseState(), T0, 1)));
    expect(offlineFirst.kind).toBe("settled");
    if (offlineFirst.kind !== "settled") return;
    expect(offlineFirst.newState.money).toBe(actionFirst.state.money);
  });

  it("no double apply: an offline write racing an action loses the CAS", async () => {
    // The action already persisted version 2 for the same interval.
    db.version = 2;
    const stale = await settleOfflineProgress(offlineInput(row(baseState(), T0, 1)));
    expect(stale.kind).toBe("cas_failed");
    expect(db.patches).toHaveLength(0);
  });

  it("short gap below min_offline_ms with nothing pending is a no-op (live tick settles it)", async () => {
    const outcome = await settleOfflineProgress(
      offlineInput(row(baseState(), "2026-07-09T00:59:30.000Z", 1)),
    );
    expect(outcome.kind).toBe("noop");
    expect(db.patches).toHaveLength(0);
  });

  it("summaries from several catch-up settlements accumulate", async () => {
    const first = await applyElapsedTicks(baseState(), T0, 1);
    clock.nowIso = "2026-07-09T03:00:00.000Z";
    const second = await applyElapsedTicks(first.state, first.nextTickAt, 1);
    const summary = (second.state as unknown as Record<string, unknown>)._offlineSettlement as {
      ticksApplied: number;
      moneyEarned: number;
    };
    expect(summary.ticksApplied).toBe(3600 + 7200);
    expect(summary.moneyEarned).toBe(3600 + 7200);
  });
});
