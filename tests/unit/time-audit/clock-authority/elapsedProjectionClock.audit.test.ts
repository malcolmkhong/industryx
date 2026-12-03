/**
 * time-audit (area A — clock authority).
 *
 * applyElapsedServerTime persists `last_tick_at` from the DB clock
 * (now_iso via applyElapsedTicks) but builds `market_supply.updatedAt`
 * with buildMarketSupplyProjection(snapshot) WITHOUT passing serverNow,
 * so the projection is stamped by the Node host clock. Live DB evidence:
 * newest market_supply.updatedAt = 18:01:32.794 vs last_tick_at =
 * 18:01:28.739 on the same row (4s apart, two clocks).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/applyElapsedTicks", () => ({ applyElapsedTicks: vi.fn() }));
vi.mock("@/lib/auth/gameStateValidator", () => ({
  extractValidatedSaveFields: vi.fn(() => ({
    money: 1000,
    totalMoneyEarned: 0,
    gameTick: 5,
    buildingsCount: 0,
  })),
}));
vi.mock("@/lib/db/game/serverGameState", () => ({
  saveServerGameStateOptimistic: vi.fn(),
}));
vi.mock("@/lib/db/game/serverGameStatePayload", () => ({
  asFullState: vi.fn((s) => s),
  stripUIFields: vi.fn((s: Record<string, unknown>) => s),
}));

import { applyElapsedTicks } from "@/lib/auth/applyElapsedTicks";
import {
  saveServerGameStateOptimistic,
  type ServerGameStateForAction,
} from "@/lib/db/game/serverGameState";
import { applyElapsedServerTime } from "@/lib/game/actions/server/shared/elapsedTickPersistence";

const DB_NOW = "2026-07-14T12:00:00.000Z";
const HOST_NOW = "2030-01-01T00:00:00.000Z";

const row = {
  full_state: { gameTick: 0, money: 1000, resources: {} },
  money: 1000,
  total_money_earned: 0,
  game_tick: 0,
  game_speed: 1,
  state_version: 3,
  last_tick_at: "2026-07-14T11:59:55.000Z",
  last_saved_at: null,
  buildings: [],
  buildings_count: 0,
  resources: {},
  research_points: 0,
  completed_research: [],
  workers: [],
  is_locked: false,
  lock_reason: null,
} as unknown as ServerGameStateForAction;

describe("time-audit A: elapsed settlement clock source", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(new Date(HOST_NOW));
    (applyElapsedTicks as ReturnType<typeof vi.fn>).mockResolvedValue({
      state: { gameTick: 5, money: 1000, resources: {} },
      elapsedTicks: 5,
      serverNow: DB_NOW,
      nextTickAt: DB_NOW,
      productionSnapshot: { production: { iron: 1 }, actualConsumption: {} },
    });
    (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mockImplementation(
      async (_u: string, _v: number, patch: Record<string, unknown>) => ({ ...row, ...patch }),
    );
  });
  afterEach(() => vi.useRealTimers());

  it("control: last_tick_at / last_saved_at come from the DB clock, not the host", async () => {
    const res = await applyElapsedServerTime(row, "u1");
    expect(res.ok).toBe(true);
    const patch = (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect(patch.last_tick_at).toBe(DB_NOW);
    expect(patch.last_saved_at).toBe(DB_NOW);
  });

  // FIXED A6: the projection is stamped with elapsed.serverNow.
  it("A6: market_supply.updatedAt is stamped with the same DB clock as last_tick_at", async () => {
    await applyElapsedServerTime(row, "u1");
    const patch = (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mock.calls[0][2];
    expect((patch.market_supply as { updatedAt: string }).updatedAt).toBe(DB_NOW);
  });
});
