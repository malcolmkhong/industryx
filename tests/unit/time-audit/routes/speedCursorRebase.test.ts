// Item 11: on a speed change the unsettled sub-tick remainder (settled at
// the OLD speed) is rebased so it is worth the same fraction of a tick at
// the NEW speed — no remainder is re-counted at the new speed.
import { describe, expect, it } from "vitest";
import { rebaseTickCursorForSpeedChange } from "@/lib/game/actions/server/handlers/speed";
import { computeTickSettlement } from "@/lib/game/production/engine/tick/elapsedTickSettlement";

const SETTLED = "2026-07-15T00:00:30.900Z";
const CURSOR = "2026-07-15T00:00:30.000Z"; // 900 ms remainder (0.9 tick @1x)
const CFG = { tickIntervalMs: 1000, maxCatchUpTicks: 100_000, minOfflineMs: 60_000, maxTickRatePerSecond: 50 };

describe("rebaseTickCursorForSpeedChange", () => {
  it("1x → 10x: 900 ms remainder becomes 90 ms (still 0.9 tick)", () => {
    const r = rebaseTickCursorForSpeedChange(
      { state_version: 1, game_speed: 1, last_tick_at: CURSOR, settled_at: SETTLED },
      10,
    );
    expect(r).toEqual({ ok: true, lastTickAt: "2026-07-15T00:00:30.810Z" });
  });

  it("10x → 1x: remainder is stretched, never shortened", () => {
    const r = rebaseTickCursorForSpeedChange(
      { state_version: 1, game_speed: 10, last_tick_at: "2026-07-15T00:00:30.850Z", settled_at: SETTLED },
      1,
    );
    // 50 ms @10x = 0.5 tick → 500 ms @1x.
    expect(r).toEqual({ ok: true, lastTickAt: "2026-07-15T00:00:30.400Z" });
  });

  it("the old remainder never yields a whole extra tick at the new speed", () => {
    const r = rebaseTickCursorForSpeedChange(
      { state_version: 1, game_speed: 1, last_tick_at: CURSOR, settled_at: SETTLED },
      10,
    );
    if (!r.ok || !r.lastTickAt) throw new Error("expected rebase");
    const settledMs = Date.parse(SETTLED);
    // Without the rebase: 900 ms at 10x = 9 ticks of free progress.
    expect(computeTickSettlement(Date.parse(CURSOR), settledMs, 10, CFG).ticks).toBe(9);
    // With the rebase: still below one tick.
    expect(computeTickSettlement(Date.parse(r.lastTickAt), settledMs, 10, CFG).ticks).toBe(0);
    // ...and the fraction completes after the remaining 0.1 tick at 10x.
    expect(computeTickSettlement(Date.parse(r.lastTickAt), settledMs + 10, 10, CFG).ticks).toBe(1);
  });

  it("no-op when the speed is unchanged or there is no cursor yet", () => {
    expect(
      rebaseTickCursorForSpeedChange({ state_version: 1, game_speed: 5, last_tick_at: CURSOR, settled_at: SETTLED }, 5),
    ).toEqual({ ok: true, lastTickAt: null });
    expect(
      rebaseTickCursorForSpeedChange({ state_version: 1, game_speed: 5, last_tick_at: null }, 10),
    ).toEqual({ ok: true, lastTickAt: null });
  });

  it("fails closed without settlement time or with an invalid stored speed", () => {
    expect(
      rebaseTickCursorForSpeedChange({ state_version: 1, game_speed: 1, last_tick_at: CURSOR }, 10).ok,
    ).toBe(false);
    expect(
      rebaseTickCursorForSpeedChange({ state_version: 1, game_speed: 3, last_tick_at: CURSOR, settled_at: SETTLED }, 10).ok,
    ).toBe(false);
  });
});
