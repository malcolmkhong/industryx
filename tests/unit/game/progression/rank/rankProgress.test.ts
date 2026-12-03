import { describe, expect, it } from "vitest";

import {
  computeRankProgress,
  computeRankScore,
  findRankForScore,
  normalizeRankThresholds,
} from "@/lib/game/progression/rank/rankProgress";

// The 12 rank names shipped in the catalog (src/lib/game/catalog/ui/prestige.ts).
// minScores are representative ascending values; the shape matches
// runtime RANK_THRESHOLDS.
const NAMES = [
  "Apprentice",
  "Foreman",
  "Manager",
  "Director",
  "VP of Operations",
  "CEO",
  "Tycoon",
  "Magnate",
  "Industrial Legend",
  "Cosmic Industrialist",
  "Galactic Emperor",
  "Universal Dominion",
];
const REAL = NAMES.map((name, i) => ({
  name,
  minScore: i === 0 ? 0 : 10_000 * 10 ** (i - 1),
  icon: `game-icons:icon-${i}`,
  color: "#aaaaaa",
}));

describe("rankProgress", () => {
  it("score 0 with the 12 real thresholds is the first rank, not MAX", () => {
    const r = computeRankProgress(0, REAL);
    expect(r.name).toBe("Apprentice");
    expect(r.nextRankName).toBe("Foreman");
    expect(r.nextRankScore).toBe(10_000);
    expect(r.progress).toBe(0);
  });

  it("handles unsorted input with duplicates and junk rows", () => {
    const shuffled = [
      REAL[5],
      REAL[0],
      REAL[11],
      { name: "Junk", minScore: Number.NaN },
      null,
      { minScore: 5 },
      REAL[1],
      REAL[0], // exact duplicate
      ...REAL.slice(2, 5).reverse(),
      ...REAL.slice(6, 11),
      REAL[1], // exact duplicate
    ];
    const normalized = normalizeRankThresholds(shuffled);
    expect(normalized.map((t) => t.name)).toEqual(NAMES);

    const atZero = computeRankProgress(0, shuffled);
    expect(atZero.name).toBe("Apprentice");
    expect(atZero.nextRankScore).toBe(10_000);

    const mid = computeRankProgress(15_000, shuffled);
    expect(mid.name).toBe("Foreman");
    expect(mid.nextRankName).toBe("Manager");
    expect(mid.progress).toBeCloseTo(5_000 / 90_000);
  });

  it("reports MAX only at the top rank", () => {
    const top = computeRankProgress(REAL[11].minScore + 1, REAL);
    expect(top.name).toBe("Universal Dominion");
    expect(top.nextRankScore).toBeNull();
    expect(top.progress).toBe(1);
  });

  it("skips same-minScore siblings so next rank is strictly higher", () => {
    const r = computeRankProgress(0, [
      { name: "A", minScore: 0 },
      { name: "B", minScore: 0 },
      { name: "C", minScore: 100 },
    ]);
    expect(r.nextRankName).toBe("C");
    expect(Number.isFinite(r.progress)).toBe(true);
  });

  it("falls back to the default rank on empty / invalid config", () => {
    expect(computeRankProgress(0, []).name).toBe("Apprentice");
    expect(computeRankProgress(0, undefined).nextRankScore).toBeNull();
  });

  it("computes the score from store fields", () => {
    expect(
      computeRankScore({
        totalMoneyEarned: 1000.7,
        buildingCount: 2,
        completedResearchCount: 1,
        contractsCompleted: 2,
        totalPrestiges: 1,
      }),
    ).toBe(1000 + 200 + 200 + 100 + 500);
    expect(
      computeRankScore({
        totalMoneyEarned: undefined,
        buildingCount: undefined,
        completedResearchCount: undefined,
        contractsCompleted: undefined,
        totalPrestiges: undefined,
      }),
    ).toBe(0);
  });
});

describe("findRankForScore", () => {
  const shuffled = [
    REAL[5], REAL[0], REAL[11], REAL[3], REAL[1], REAL[2],
    REAL[4], REAL[6], REAL[7], REAL[8], REAL[9], REAL[10],
  ];

  it("matches the sorted top-down lookup for valid sorted data", () => {
    for (const score of [0, 9_999, 10_000, 150_000, 10_000_000, 1e15]) {
      let expected = REAL[0];
      for (let i = REAL.length - 1; i >= 0; i--) {
        if (score >= REAL[i].minScore) {
          expected = REAL[i];
          break;
        }
      }
      expect(findRankForScore(score, REAL)).toBe(expected);
    }
  });

  it("is order-independent (unsorted config resolves the same rank)", () => {
    for (const score of [0, 10_000, 150_000, 1e15]) {
      expect(findRankForScore(score, shuffled)).toBe(findRankForScore(score, REAL));
    }
    expect(findRankForScore(0, shuffled)?.name).toBe("Apprentice");
    expect(findRankForScore(1e15, shuffled)?.name).toBe("Universal Dominion");
  });

  it("returns the lowest rank below the minimum and null for empty/invalid config", () => {
    expect(findRankForScore(-5, REAL)?.name).toBe("Apprentice");
    expect(findRankForScore(100, [])).toBeNull();
    expect(findRankForScore(100, [{ name: "", minScore: Number.NaN }])).toBeNull();
  });
});
