/**
 * Pure rank-threshold helpers shared by every rank consumer (dashboard
 * RankBar, store rank state, leaderboard panel, prestige leaderboard
 * submission).
 *
 * Runtime rank thresholds come from admin-editable config and may contain
 * malformed rows, duplicates, or rows out of minScore order. Every lookup
 * walks thresholds from the top down, which is only correct on an
 * ascending, de-duplicated list — so consumers MUST normalize first.
 */

export interface RankThreshold {
  name: string;
  minScore: number;
  icon?: string;
  color?: string;
}

export interface RankProgress {
  name: string;
  icon: string;
  color: string;
  score: number;
  /** Next rank's name, or null when the current rank is the highest. */
  nextRankName: string | null;
  /** Next rank's minScore, or null when the current rank is the highest. */
  nextRankScore: number | null;
  /** 0..1 progress toward the next rank (1 at max rank). */
  progress: number;
}

export const FALLBACK_RANK: Required<RankThreshold> = {
  name: "Apprentice",
  icon: "game-icons:medal",
  color: "#a0a0a0",
  minScore: 0,
};

function isValidThreshold(candidate: unknown): candidate is RankThreshold {
  if (!candidate || typeof candidate !== "object") return false;
  const c = candidate as Partial<RankThreshold>;
  return (
    typeof c.name === "string" &&
    c.name.length > 0 &&
    typeof c.minScore === "number" &&
    Number.isFinite(c.minScore)
  );
}

/**
 * Filter invalid rows, drop exact duplicates (same name + minScore, first
 * occurrence wins) and sort ascending by minScore. Stable for equal
 * minScore so config order breaks ties deterministically.
 */
export function normalizeRankThresholds(input: unknown): RankThreshold[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: RankThreshold[] = [];
  for (const candidate of input) {
    if (!isValidThreshold(candidate)) continue;
    const key = `${candidate.name}\u0000${candidate.minScore}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(candidate);
  }
  return out.sort((a, b) => a.minScore - b.minScore);
}

/**
 * Highest normalized threshold whose minScore is <= score. Scores below the
 * lowest rank resolve to the lowest rank. Returns null only when there is
 * no valid threshold at all.
 */
export function findRankForScore<T extends RankThreshold>(
  score: number,
  rawThresholds: readonly T[],
): T | null {
  // normalizeRankThresholds validates each row at runtime, so a malformed
  // config array (typed T[] but not actually conforming) is still safe.
  const thresholds = normalizeRankThresholds(rawThresholds) as T[];
  if (thresholds.length === 0) return null;
  for (let i = thresholds.length - 1; i >= 0; i--) {
    if (score >= thresholds[i].minScore) return thresholds[i];
  }
  return thresholds[0];
}

export function computeRankScore(input: {
  totalMoneyEarned: number | null | undefined;
  buildingCount: number | null | undefined;
  completedResearchCount: number | null | undefined;
  contractsCompleted: number | null | undefined;
  totalPrestiges: number | null | undefined;
}): number {
  const score = Math.floor(
    (input.totalMoneyEarned ?? 0) +
      (input.buildingCount ?? 0) * 100 +
      (input.completedResearchCount ?? 0) * 200 +
      (input.contractsCompleted ?? 0) * 50 +
      (input.totalPrestiges ?? 0) * 500,
  );
  return Number.isFinite(score) ? score : 0;
}

export function computeRankProgress(
  score: number,
  rawThresholds: unknown,
): RankProgress {
  const normalized = normalizeRankThresholds(rawThresholds);
  const thresholds = normalized.length > 0 ? normalized : [FALLBACK_RANK];

  // Below the lowest configured rank still shows the lowest rank (never
  // "max"), with progress toward the second one.
  let currentIndex = 0;
  for (let i = thresholds.length - 1; i >= 0; i--) {
    if (score >= thresholds[i].minScore) {
      currentIndex = i;
      break;
    }
  }
  const currentRank = thresholds[currentIndex];
  // Skip same-minScore siblings so the "next" rank is strictly higher and
  // the progress denominator is never zero.
  let nextRank: RankThreshold | null = null;
  for (let i = currentIndex + 1; i < thresholds.length; i++) {
    if (thresholds[i].minScore > currentRank.minScore) {
      nextRank = thresholds[i];
      break;
    }
  }

  const rawProgress = nextRank
    ? (score - currentRank.minScore) / (nextRank.minScore - currentRank.minScore)
    : 1;

  return {
    name: currentRank.name,
    icon: currentRank.icon ?? FALLBACK_RANK.icon,
    color: currentRank.color ?? FALLBACK_RANK.color,
    score,
    nextRankName: nextRank?.name ?? null,
    nextRankScore: nextRank?.minScore ?? null,
    progress: Math.min(
      1,
      Math.max(0, Number.isFinite(rawProgress) ? rawProgress : 1),
    ),
  };
}
