/**
 * Store rank state must not depend on the order of runtime rank-threshold
 * rows (admin-editable config may return them unsorted / duplicated).
 * Also guards that no rank consumer walks raw RANK_THRESHOLDS by index
 * instead of going through the shared normalized helpers.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { GetFn } from "@/lib/game/state/store-actions/_actionTypes";

const HOIST_RANK_THRESHOLDS = vi.hoisted((): unknown[] => []);

vi.mock("@/lib/game/config/configCache", () => ({
  RANK_THRESHOLDS: HOIST_RANK_THRESHOLDS,
}));

import { getCurrentRankState } from "@/lib/game/state/store-actions/rank/rankScore";

const rank = (name: string, minScore: number) => ({
  name,
  minScore,
  icon: `game-icons:${name.toLowerCase()}`,
  color: "#aaaaaa",
});
const SORTED = [
  rank("Apprentice", 0),
  rank("Foreman", 10_000),
  rank("Manager", 100_000),
  rank("Director", 1_000_000),
];

function stateWithMoney(totalMoneyEarned: number) {
  return () => ({
    totalMoneyEarned,
    buildings: [],
    completedResearch: [],
    stats: { contractsCompleted: 0 },
    prestigeState: { totalPrestiges: 0 },
  });
}

function rankFor(money: number, thresholds: unknown[]) {
  HOIST_RANK_THRESHOLDS.splice(0, HOIST_RANK_THRESHOLDS.length, ...thresholds);
  return getCurrentRankState(stateWithMoney(money) as unknown as GetFn);
}

describe("getCurrentRankState with unsorted thresholds", () => {
  it("resolves the same rank/progress for unsorted and sorted config", () => {
    const unsorted = [SORTED[3], SORTED[0], SORTED[2], SORTED[1], SORTED[2]];
    for (const money of [0, 5_000, 10_000, 250_000, 5_000_000]) {
      expect(rankFor(money, unsorted)).toEqual(rankFor(money, SORTED));
    }
  });

  it("keeps valid sorted behavior (current + next rank)", () => {
    const r = rankFor(55_000, SORTED);
    expect(r.name).toBe("Foreman");
    expect(r.nextRankScore).toBe(100_000);
    expect(r.progress).toBeCloseTo(0.5, 5);
  });

  it("a lower rank listed after a higher one no longer caps the player", () => {
    // Old top-down walk on raw order returned Foreman here.
    const r = rankFor(5_000_000, [SORTED[0], SORTED[3], SORTED[1]]);
    expect(r.name).toBe("Director");
    expect(r.nextRankScore).toBeNull();
  });
});

describe("rank consumers use normalized helpers", () => {
  const ROOT = process.cwd();
  const ALLOWED = new Set(["src/lib/game/config/runtimeCache.ts"]);

  function walk(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
      const p = join(dir, entry);
      if (statSync(p).isDirectory()) walk(p, out);
      else if (/\.(ts|tsx)$/.test(entry)) out.push(p);
    }
    return out;
  }

  it("no source file indexes or re-orders raw RANK_THRESHOLDS", () => {
    const offenders = walk(join(ROOT, "src"))
      .map((p) => ({ rel: relative(ROOT, p).replace(/\\/g, "/"), src: readFileSync(p, "utf8") }))
      .filter(({ rel }) => !ALLOWED.has(rel))
      .filter(({ src }) =>
        /RANK_THRESHOLDS\[|\[\.\.\.RANK_THRESHOLDS\]|RANK_THRESHOLDS\.(reverse|find|length)/.test(src),
      )
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });
});
