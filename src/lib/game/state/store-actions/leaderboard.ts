// ============================================
// Leaderboard Actions Factory
// ============================================
import type { LeaderboardEntry } from '../../shared/types/types';
import type { SetFn, GetFn } from "./_actionTypes";

export function createLeaderboardActions(set: SetFn, get: GetFn) {
  return {
    // COSMETIC / CLIENT-ONLY: a local top-10 list for display. It is not an
    // economy value, is not accepted by /api/game/state/sync and is NOT
    // persisted — the server state's copy wins on the next load. Ranked
    // leaderboard data is server-side (prestige/leaderboardSubmission.ts).
    addLeaderboardEntry: (entry: LeaderboardEntry) => {
      const state = get();
      const updatedEntries = [...state.leaderboardEntries, entry]
        .sort((a: LeaderboardEntry, b: LeaderboardEntry) => b.score - a.score)
        .slice(0, 10)
        .map((e: LeaderboardEntry, i: number) => ({ ...e, rank: i + 1 }));
      set({ leaderboardEntries: updatedEntries });
    },
  };
}
