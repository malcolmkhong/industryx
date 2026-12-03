// Server-authoritative daily reward claim validator (read-only).
//
// Decides whether `day` may be claimed TODAY and computes the
// server-owned streak that the claim will persist. Does NOT mutate
// state — the handler applies the result via the mutator in the same
// versioned (CAS) write.
//
// Rules (SERVER_TIME_AUDIT T8; documented in docs/SERVER_TIME_AUDIT.md)
// live in the shared pure helper `getClaimableDailyReward`
// (progression/dailyRewards/dailyRewardSchedule.ts), which the client UI
// uses too, so the claimable day shown to players cannot drift from the
// server rule:
//   1. `today` is the UTC calendar date derived from the DB clock
//      (`now_iso()`), never host-local time. A malformed key fails closed.
//   2. Once per UTC day: a claim is refused when the server-owned
//      `loginStreak.lastLoginDate` already equals `today`. A
//      `lastLoginDate` AFTER `today` (DB clock rolled back) also refuses.
//   3. Streak: if `lastLoginDate` is exactly yesterday (UTC) the streak
//      continues (`currentStreak + 1`); otherwise (missed day, first
//      claim, or unreadable date) it resets to 1.
//   4. The only claimable slot is the streak position:
//      `((nextStreak - 1) % 7) + 1`. Any other day is refused.
//   5. Weekly track reset: whenever the expected slot is day 1 (fresh
//      streak, missed day, or wrap after day 7) the 7-slot track is
//      rebuilt from the server reward template with every slot
//      unclaimed. A mid-week track that lacks the expected slot
//      (legacy empty track) is rebuilt with earlier days marked claimed.
//   6. `longestStreak = max(longestStreak, nextStreak)`,
//      `totalLogins + 1`, `lastLoginDate = today`.

import type {
  DailyReward,
  ServerGameData,
} from "../../../shared/types/types";
import {
  getClaimableDailyReward,
  isUtcDateKey,
  previousUtcDateKey,
  type DailyRewardTemplate,
} from "../../../progression/dailyRewards/dailyRewardSchedule";

export { isUtcDateKey, previousUtcDateKey };
export type { DailyRewardTemplate };

export interface ClaimDailyRewardContext {
  /** UTC date (YYYY-MM-DD) derived from the DB clock. */
  today: string;
  /** Server-authoritative weekly reward template (WEEKLY_DAILY_REWARDS). */
  template: DailyRewardTemplate;
}

export interface ClaimDailyRewardValidationOk {
  ok: true;
  /** Index of the claimed slot inside `weeklyRewards`. */
  rewardIdx: number;
  /** Weekly track the mutation must start from (possibly reset). */
  weeklyRewards: DailyReward[];
  /** Server-computed streak values to persist with the claim. */
  currentStreak: number;
  longestStreak: number;
  totalLogins: number;
  /** Equals `ctx.today`; recorded as `loginStreak.lastLoginDate`. */
  claimDate: string;
}
export interface ClaimDailyRewardValidationFail {
  ok: false;
  error: string;
  code: string;
}

function nonNegativeInt(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : 0;
}

function fail(code: string, error: string): ClaimDailyRewardValidationFail {
  return { ok: false, code, error };
}

export function validateClaimDailyReward(
  day: number,
  state: Partial<ServerGameData>,
  ctx: ClaimDailyRewardContext,
): ClaimDailyRewardValidationOk | ClaimDailyRewardValidationFail {
  if (!Number.isInteger(day) || day < 1 || day > 7) {
    return fail("DAILY_REWARD_INVALID_DAY", "Day must be an integer between 1 and 7");
  }

  const streak = state.loginStreak;
  const schedule = getClaimableDailyReward(streak, ctx.today, ctx.template);

  switch (schedule.status) {
    case "time_unavailable":
      return fail(
        "SERVER_TIME_UNAVAILABLE",
        "Server time unavailable — refusing to claim daily reward",
      );
    case "claimed_today":
      return fail(
        "DAILY_REWARD_ALREADY_CLAIMED_TODAY",
        "Daily reward already claimed today (UTC)",
      );
    case "clock_rollback":
      return fail(
        "DAILY_REWARD_CLOCK_ROLLBACK",
        "Last daily reward claim is later than server time — refusing to claim",
      );
    default:
      break;
  }

  if (day !== schedule.day) {
    return fail(
      "DAILY_REWARD_WRONG_DAY",
      `Only day ${schedule.day} of the weekly track can be claimed today`,
    );
  }
  if (schedule.status === "not_configured") {
    return fail(
      "DAILY_REWARD_NOT_CONFIGURED",
      `No daily reward configured for day ${day}`,
    );
  }
  if (schedule.status === "slot_claimed") {
    return fail(
      "DAILY_REWARD_SLOT_CLAIMED",
      `Daily reward for day ${day} already claimed`,
    );
  }

  const weeklyRewards = schedule.weeklyRewards;
  const rewardIdx = weeklyRewards.findIndex((r) => r.day === day);
  const currentStreak = schedule.nextStreak;

  return {
    ok: true,
    rewardIdx,
    weeklyRewards,
    currentStreak,
    longestStreak: Math.max(nonNegativeInt(streak?.longestStreak), currentStreak),
    totalLogins: nonNegativeInt(streak?.totalLogins) + 1,
    claimDate: ctx.today,
  };
}
