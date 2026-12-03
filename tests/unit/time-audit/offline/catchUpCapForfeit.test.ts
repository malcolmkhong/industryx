// Item 10: large catch-up. max_offline_ticks is the absolute per-settlement
// cap on EVERY settlement path (action / live tick / offline all use
// computeTickSettlement with the same loaded tunables). Time beyond the cap
// is forfeited: the cursor jumps to now, so the excess is never credited
// later in cap-sized chunks.
import { describe, expect, it } from "vitest";
import { computeTickSettlement } from "@/lib/game/production/engine/tick/elapsedTickSettlement";

const CFG = { tickIntervalMs: 1000, maxCatchUpTicks: 28_800, minOfflineMs: 60_000, maxTickRatePerSecond: 50 };
const NOW = Date.parse("2026-07-20T00:00:00.000Z");

describe("catch-up cap forfeits the excess", () => {
  it("a 7-day absence at 10x settles exactly the cap and moves the cursor to now", () => {
    const start = NOW - 7 * 86_400_000;
    const s = computeTickSettlement(start, NOW, 10, CFG);
    expect(s.ticks).toBe(28_800);
    expect(s.cappedByCatchUp).toBe(true);
    expect(s.nextCursorMs).toBe(NOW);
    expect(s.forfeitedMs).toBe(s.elapsedMs - s.consumedMs);
    expect(s.forfeitedMs).toBeGreaterThan(0);
  });

  it("the forfeited remainder is never credited by a follow-up settlement", () => {
    const first = computeTickSettlement(NOW - 30 * 86_400_000, NOW, 1, CFG);
    const again = computeTickSettlement(first.nextCursorMs, NOW, 1, CFG);
    expect(again.ticks).toBe(0);
    // Only real time after the cursor is credited afterwards.
    const later = computeTickSettlement(first.nextCursorMs, NOW + 5_000, 1, CFG);
    expect(later.ticks).toBe(5);
  });

  it("total credit over many requests is bounded by cap + real time since", () => {
    let cursor = NOW - 30 * 86_400_000;
    let total = 0;
    for (let i = 0; i < 10; i += 1) {
      const now = NOW + i * 1000;
      const s = computeTickSettlement(cursor, now, 1, CFG);
      total += s.ticks;
      cursor = s.nextCursorMs;
    }
    expect(total).toBe(28_800 + 9);
  });
});
