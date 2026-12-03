// Time-audit (area 4): daily reward time-gating.
// Uses the real server validator + mutator used by
// handleClaimDailyRewardAction (handlers/rewards.ts).

import { describe, expect, it } from "vitest";
import { validateClaimDailyReward } from "@/lib/game/production/engine/validators/rewards";
import { applyClaimDailyRewardMutation } from "@/lib/game/production/engine/mutators/rewards";
import type { ServerGameData } from "@/lib/game/shared/types/types";

const TODAY = "2026-07-15";
const TEMPLATE = [1, 2, 3, 4, 5, 6, 7].map((day) => ({
  day, type: "money" as const, amount: 100,
}));

function freshState(): Partial<ServerGameData> {
  return {
    money: 0,
    totalMoneyEarned: 0,
    loginStreak: {
      currentStreak: 3,
      longestStreak: 3,
      lastLoginDate: "2026-07-14",
      totalLogins: 3,
      weeklyRewards: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
        day, type: "money", amount: 100, claimed: day <= 3,
      })),
    },
  } as unknown as Partial<ServerGameData>;
}

function validate(day: number, state: Partial<ServerGameData>, today = TODAY) {
  return validateClaimDailyReward(day, state, { today, template: TEMPLATE });
}

function claim(state: Partial<ServerGameData>, day: number, today = TODAY): Partial<ServerGameData> {
  const v = validate(day, state, today);
  if (!v.ok) throw new Error(v.error);
  const patch = applyClaimDailyRewardMutation(
    {
      day,
      rewardIdx: v.rewardIdx,
      rewardResource: null,
      claimDate: v.claimDate,
      multiplier: 1,
      rewardAmountOverride: 100,
      weeklyRewards: v.weeklyRewards,
      currentStreak: v.currentStreak,
      longestStreak: v.longestStreak,
      totalLogins: v.totalLogins,
    },
    state,
  );
  return { ...state, ...patch };
}

describe("time-audit: daily reward", () => {
  it("rejects a second claim of the same day slot", () => {
    const s = claim(freshState(), 4);
    expect(validate(4, s).ok).toBe(false);
  });

  it("stamps lastLoginDate from the server-supplied claimDate", () => {
    const s = claim(freshState(), 4);
    expect(s.loginStreak?.lastLoginDate).toBe(TODAY);
  });

  // FIXED A4 (T8): the validator compares the server-owned lastLoginDate
  // with the DB-clock UTC date.
  it("A4: refuses a second daily claim on the same server UTC day", () => {
    const s = claim(freshState(), 4);
    expect(s.loginStreak?.lastLoginDate).toBe(TODAY);
    expect(validate(5, s).ok).toBe(false);
  });

  it("A4: claiming all 7 days in one day is impossible", () => {
    let s = freshState();
    for (const d of [1, 2, 3, 4, 5, 6, 7]) {
      try {
        s = claim(s, d);
      } catch {
        // rejected by the once-per-UTC-day / streak-position gate
      }
    }
    expect(s.money).toBeLessThanOrEqual(100);
  });

  // FIXED A5 (T8): the new streak is persisted in loginStreak.
  it("A5: claim on the day after lastLoginDate advances persisted currentStreak", () => {
    const s = claim(freshState(), 4);
    expect(s.loginStreak?.currentStreak).toBe(4);
  });
});
