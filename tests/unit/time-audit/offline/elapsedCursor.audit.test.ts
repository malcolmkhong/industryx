// Time-audit (area 3/8): tick cursor (last_tick_at) advancement in
// applyElapsedServerTime. The cursor must advance by exactly the time that
// was converted into ticks, otherwise fractional remainders and capped
// time are silently destroyed.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/applyElapsedTicks", () => ({
  applyElapsedTicks: vi.fn(),
}));

vi.mock("@/lib/auth/gameStateValidator", () => ({
  extractValidatedSaveFields: vi.fn(() => ({})),
}));

vi.mock("@/lib/db/game/serverGameState", () => ({
  saveServerGameStateOptimistic: vi.fn(async (_u: string, _v: number, patch: Record<string, unknown>) => ({
    ...patch,
  })),
}));

vi.mock("@/lib/db/game/serverGameStatePayload", () => ({
  asFullState: vi.fn((s: unknown) => s),
  stripUIFields: vi.fn((s: Record<string, unknown>) => s),
}));

import { applyElapsedTicks } from "@/lib/auth/applyElapsedTicks";
import { saveServerGameStateOptimistic } from "@/lib/db/game/serverGameState";
import type { ServerGameStateForAction } from "@/lib/db/game/serverGameState";
import { applyElapsedServerTime } from "@/lib/game/actions/server/shared/elapsedTickPersistence";

const LAST = "2026-07-14T12:00:00.000Z";

function row(overrides: Record<string, unknown> = {}): ServerGameStateForAction {
  return {
    full_state: { gameTick: 0, money: 0, resources: {} },
    money: 0,
    total_money_earned: 0,
    game_tick: 0,
    game_speed: 1,
    state_version: 3,
    last_tick_at: LAST,
    buildings: [],
    resources: {},
    research_points: 0,
    completed_research: [],
    workers: [],
    ...overrides,
  } as unknown as ServerGameStateForAction;
}

function plus(iso: string, ms: number): string {
  return new Date(Date.parse(iso) + ms).toISOString();
}

function persistedCursor(): string {
  const call = (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mock.calls.at(-1);
  return (call?.[2] as { last_tick_at: string }).last_tick_at;
}

describe("time-audit: elapsed tick cursor", () => {
  beforeEach(() => vi.clearAllMocks());

  it("rejects a game_speed outside {1,2,5,10} before ticking", async () => {
    const r = await applyElapsedServerTime(row({ game_speed: 3 }), "u1");
    expect(r.ok).toBe(false);
    expect(applyElapsedTicks).not.toHaveBeenCalled();
  });

  it("does not touch the cursor when 0 ticks elapsed (sub-tick remainder kept)", async () => {
    (applyElapsedTicks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      state: {}, elapsedTicks: 0, serverNow: plus(LAST, 900), nextTickAt: LAST, productionSnapshot: null,
    });
    const r = await applyElapsedServerTime(row(), "u1");
    expect(r.ok).toBe(true);
    expect(saveServerGameStateOptimistic).not.toHaveBeenCalled();
  });

  it("bumps state_version by exactly 1 per settlement (CAS on read version)", async () => {
    (applyElapsedTicks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      state: { gameTick: 1 }, elapsedTicks: 1, serverNow: plus(LAST, 1000), nextTickAt: plus(LAST, 1000), productionSnapshot: null,
    });
    await applyElapsedServerTime(row(), "u1");
    const call = (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(call[1]).toBe(3);
    expect((call[2] as { state_version: number }).state_version).toBe(4);
  });

  // FIXED A2: 1.9s at 1x yields 1 tick; the persisted cursor is the
  // settlement cursor (LAST + 1000ms), not serverNow — 0.9s carries over.
  it("A2: cursor advances only by consumed time (1 tick = 1000ms)", async () => {
    (applyElapsedTicks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      state: { gameTick: 1 }, elapsedTicks: 1, serverNow: plus(LAST, 1900),
      nextTickAt: plus(LAST, 1000), productionSnapshot: null,
    });
    await applyElapsedServerTime(row(), "u1");
    expect(persistedCursor()).toBe(plus(LAST, 1000));
  });

  // FIXED A1: persistence writes the settlement cursor; whatever the tick
  // math did not consume stays ahead of the cursor for the next settlement.
  it("A1: capped settlement keeps the unconsumed remainder (50 ticks = 50s)", async () => {
    (applyElapsedTicks as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      state: { gameTick: 50 }, elapsedTicks: 50, serverNow: plus(LAST, 3_600_000),
      nextTickAt: plus(LAST, 50_000), productionSnapshot: null,
    });
    await applyElapsedServerTime(row(), "u1");
    expect(persistedCursor()).toBe(plus(LAST, 50_000));
  });
});
