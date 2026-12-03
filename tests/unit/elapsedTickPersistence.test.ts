import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/applyElapsedTicks", () => ({
  applyElapsedTicks: vi.fn(),
}));

vi.mock("@/lib/auth/gameStateValidator", () => ({
  extractValidatedSaveFields: vi.fn(() => ({
    money: 1000,
    totalMoneyEarned: 0,
    gameTick: 0,
    buildingsCount: 0,
  })),
}));

vi.mock("@/lib/db/game/serverGameState", () => ({
  saveServerGameStateOptimistic: vi.fn(),
  loadServerGameStateForAction: vi.fn(),
}));

vi.mock("@/lib/db/game/serverGameStatePayload", () => ({
  asFullState: vi.fn((state) => state),
  // C-003: writers now call stripUIFields before asFullState. The test
  // mock must export it; we provide a pass-through.
  stripUIFields: vi.fn((state: Record<string, unknown>) => state),
}));

import { applyElapsedTicks } from "@/lib/auth/applyElapsedTicks";
import {
  loadServerGameStateForAction,
  saveServerGameStateOptimistic,
} from "@/lib/db/game/serverGameState";
import type { ServerGameStateForAction } from "@/lib/db/game/serverGameState";
import { applyElapsedServerTime } from "@/lib/game/actions/server/shared/elapsedTickPersistence";

const baseState = {
  full_state: { gameTick: 0, money: 2000, resources: {} },
  money: 2000,
  total_money_earned: 0,
  game_tick: 0,
  game_speed: 1,
  state_version: 1,
  state_hash: "hash",
  last_tick_at: null,
  last_saved_at: null,
  buildings: [],
  buildings_count: 0,
  resources: {},
  research_points: 0,
  completed_research: [],
  workers: [],
  is_locked: false,
  lock_reason: null,
  cheat_flag_count: 0,
} as unknown as ServerGameStateForAction;

describe("applyElapsedServerTime", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("initializes last_tick_at for brand-new server state without applying ticks", async () => {
    (applyElapsedTicks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      state: baseState.full_state,
      elapsedTicks: 0,
      serverNow: "2026-07-14T12:00:00.000Z",
      nextTickAt: "2026-07-14T12:00:00.000Z",
    });
    (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...baseState,
      last_tick_at: "2026-07-14T12:00:00.000Z",
      last_saved_at: "2026-07-14T12:00:00.000Z",
    });

    const result = await applyElapsedServerTime(baseState, "user-1");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.elapsedTicks).toBe(0);
    expect(result.activeServerState.last_tick_at).toBe(
      "2026-07-14T12:00:00.000Z",
    );
    // CRIT-3 fix (2026-07-14): cursor init now also writes back the
    // denormalized columns derived from the overlaid full_state so a
    // stale row self-heals on first cursor init (instead of leaving
    // null denorm cols to be overlaid as 0 on next hydration).
    expect(saveServerGameStateOptimistic).toHaveBeenCalledWith(
      "user-1",
      1,
      expect.objectContaining({
        last_tick_at: "2026-07-14T12:00:00.000Z",
        last_saved_at: "2026-07-14T12:00:00.000Z",
        money: 2000,
        total_money_earned: 0,
        buildings: [],
        buildings_count: 0,
        completed_research: [],
        game_tick: 0,
        research_points: 0,
        resources: {},
        workers: [],
      }),
    );
  });

  // PR-BP-2 (V-032, NEW-TEST-031): the post-tick persistence patch must
  // include the slim server-only `market_supply` projection derived
  // from the elapsed post-tick snapshot. The aggregate cron reads this
  // column — never `full_state.productionSnapshot`, which `stripUIFields`
  // removes before persistence.
  it("NEW-TEST-031: writes market_supply projection on post-tick persist", async () => {
    const postTickState = {
      ...(baseState.full_state as Record<string, unknown>),
      gameTick: 5,
      money: 2500,
      resources: { iron: 10 },
    } as typeof baseState.full_state;
    const postTickSnapshot = {
      production: { iron: 3 },
      actualConsumption: { iron: 1 },
      consumption: { iron: 1 },
      // Other ProductionSnapshot fields are irrelevant for the projection
      // but ensure the helper reads only the slim subset.
      buildings: {},
      powerProduction: 0,
      powerConsumption: 0,
      powerEfficiency: 1,
      powerOverload: false,
      payoutPerCycle: 0,
      payoutBreakdown: { extractors: 0, factories: 0, power: 0 },
      sellMultiplier: 0,
      endgameMoney: 0,
      endgameResearch: 0,
      endgameCorp: 0,
      moneyIncomeRate: 0,
      moneyExpenseRate: 0,
      rpIncomeRate: 0,
      rpExpenseRate: 0,
      cpIncomeRate: 0,
      cpExpenseRate: 0,
    };
    (applyElapsedTicks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      state: postTickState,
      elapsedTicks: 5,
      serverNow: "2026-07-14T12:00:00.000Z",
      nextTickAt: "2026-07-14T12:00:00.000Z",
      productionSnapshot: postTickSnapshot,
    });
    (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ...baseState,
      full_state: postTickState,
      state_version: 2,
      last_tick_at: "2026-07-14T12:00:00.000Z",
      last_saved_at: "2026-07-14T12:00:00.000Z",
    });

    const result = await applyElapsedServerTime(baseState, "user-1");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.elapsedTicks).toBe(5);

    // The patch MUST carry a slim market_supply projection derived from
    // the elapsed post-tick snapshot. Aggregate cron depends on this.
    expect(saveServerGameStateOptimistic).toHaveBeenCalledWith(
      "user-1",
      1,
      expect.objectContaining({
        market_supply: expect.objectContaining({
          production: { iron: 3 },
          actualConsumption: { iron: 1 },
          updatedAt: expect.any(String),
        }),
        state_version: 2,
        last_tick_at: "2026-07-14T12:00:00.000Z",
        last_saved_at: "2026-07-14T12:00:00.000Z",
      }),
    );
  });
});

// ─── T1 / T11: cursor carry-over and CAS-loser handling ────────────────

const LAST = "2026-07-14T12:00:00.000Z";
const ticking = {
  ...baseState,
  last_tick_at: LAST,
  full_state: { ...(baseState.full_state as Record<string, unknown>), gameSpeed: 1, buildings: [] },
} as unknown as ServerGameStateForAction;

function settled(ticks: number, nextTickAt: string) {
  return {
    state: { ...(ticking.full_state as Record<string, unknown>), gameTick: ticks },
    elapsedTicks: ticks,
    serverNow: "2026-07-14T12:00:05.900Z",
    nextTickAt,
    settlement: null,
    productionSnapshot: null,
  };
}

const mockApply = applyElapsedTicks as ReturnType<typeof vi.fn>;
const mockSave = saveServerGameStateOptimistic as ReturnType<typeof vi.fn>;
const mockLoad = loadServerGameStateForAction as ReturnType<typeof vi.fn>;

describe("applyElapsedServerTime — cursor + CAS", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApply.mockReset();
    mockSave.mockReset();
    mockLoad.mockReset();
  });

  it("persists the settlement cursor (remainder carried), not serverNow", async () => {
    mockApply.mockResolvedValueOnce(settled(5, "2026-07-14T12:00:05.000Z"));
    mockSave.mockImplementationOnce(async (_u, _v, patch) => ({ ...ticking, ...patch }));
    const r = await applyElapsedServerTime(ticking, "user-1");
    expect(r.ok).toBe(true);
    const patch = mockSave.mock.calls[0][2] as { last_tick_at: string; last_saved_at: string };
    expect(patch.last_tick_at).toBe("2026-07-14T12:00:05.000Z");
    expect(patch.last_saved_at).toBe("2026-07-14T12:00:05.900Z");
  });

  it("CAS loser re-reads and settles only after the winner's cursor (no double apply)", async () => {
    const winnerRow = {
      ...ticking,
      state_version: 2,
      last_tick_at: "2026-07-14T12:00:05.000Z",
    } as unknown as ServerGameStateForAction;
    mockApply
      .mockResolvedValueOnce(settled(5, "2026-07-14T12:00:05.000Z"))
      .mockResolvedValueOnce({ ...settled(0, "2026-07-14T12:00:05.000Z"), state: winnerRow.full_state });
    mockSave.mockResolvedValueOnce(null); // lost the race
    mockLoad.mockResolvedValueOnce(winnerRow);

    const r = await applyElapsedServerTime(ticking, "user-1");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // The retry ran against the winner's cursor/version, applied 0 ticks
    // and wrote nothing more.
    expect(mockApply.mock.calls[1][1]).toBe("2026-07-14T12:00:05.000Z");
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(r.elapsedTicks).toBe(0);
    expect(r.activeServerState.state_version).toBe(2);
  });

  it("returns a retryable 409 ELAPSED_TICK_CONFLICT when the retry loses again", async () => {
    mockApply.mockResolvedValue(settled(5, "2026-07-14T12:00:05.000Z"));
    mockSave.mockResolvedValue(null);
    mockLoad
      .mockResolvedValueOnce({ ...ticking, state_version: 2 })
      .mockResolvedValueOnce({ ...ticking, state_version: 3 });

    const r = await applyElapsedServerTime(ticking, "user-1");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(409);
    const body = (await r.response.json()) as { code: string; stateVersion: number };
    expect(body.code).toBe("ELAPSED_TICK_CONFLICT");
    expect(body.stateVersion).toBe(3);
    expect(mockSave).toHaveBeenCalledTimes(2);
  });

  it("keeps fail-closed 503 when the write fails without a version change (real DB error)", async () => {
    mockApply.mockResolvedValueOnce(settled(5, "2026-07-14T12:00:05.000Z"));
    mockSave.mockResolvedValueOnce(null);
    mockLoad.mockResolvedValueOnce({ ...ticking, state_version: 1 });

    const r = await applyElapsedServerTime(ticking, "user-1");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(503);
    const body = (await r.response.json()) as { code: string };
    expect(body.code).toBe("ELAPSED_TICK_PERSIST_FAILED");
  });

  it("keeps fail-closed 503 when the re-read itself fails", async () => {
    mockApply.mockResolvedValueOnce(settled(5, "2026-07-14T12:00:05.000Z"));
    mockSave.mockRejectedValueOnce(new Error("connection reset"));
    mockLoad.mockRejectedValueOnce(new Error("connection reset"));

    const r = await applyElapsedServerTime(ticking, "user-1");
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.response.status).toBe(503);
  });
});