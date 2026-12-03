import { describe, expect, it } from "vitest";
import {
  selectTickerHeadlines,
  tickerDurationMs,
} from "@/components/game/headers/parts/newsTickerHeadlines";
import type { GameNotification } from "@/lib/game/shared/types/notifications";

function n(
  id: string,
  gameTick: number,
  extra: Partial<GameNotification> = {},
): GameNotification {
  return { id, type: "info", message: `msg ${id}`, gameTick, read: false, ...extra };
}

const OPTS = { recentTicks: 600, maxItems: 3 };

describe("selectTickerHeadlines", () => {
  it("returns nothing when there are no notifications (ticker hidden)", () => {
    expect(selectTickerHeadlines([], 1000, OPTS)).toEqual([]);
  });

  it("drops read, empty and stale notifications", () => {
    const out = selectTickerHeadlines(
      [
        n("read", 990, { read: true }),
        n("empty", 990, { message: "   " }),
        n("stale", 100),
        n("fresh", 900),
      ],
      1000,
      OPTS,
    );
    expect(out.map((h) => h.id)).toEqual(["fresh"]);
  });

  it("orders newest first and caps the count", () => {
    const out = selectTickerHeadlines(
      [n("a", 500), n("b", 900), n("c", 700), n("d", 800)],
      1000,
      OPTS,
    );
    expect(out.map((h) => h.id)).toEqual(["b", "d", "c"]);
  });

  it("is safe with a non-finite tick or zero max", () => {
    expect(selectTickerHeadlines([n("a", 1)], Number.NaN, OPTS)).toEqual([]);
    expect(selectTickerHeadlines([n("a", 1)], 2, { ...OPTS, maxItems: 0 })).toEqual([]);
  });
});

describe("tickerDurationMs", () => {
  it("never goes below the floor", () => {
    expect(tickerDurationMs([n("a", 1)], 110, 12_000)).toBe(12_000);
  });

  it("grows with the headline length", () => {
    const long = n("a", 1, { message: "x".repeat(400) });
    expect(tickerDurationMs([long], 110, 12_000)).toBe((400 + 6) * 110);
  });
});
