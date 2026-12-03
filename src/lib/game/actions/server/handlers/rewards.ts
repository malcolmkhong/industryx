import { validateClaimDailyReward } from "@/lib/game/production/engine/validators/rewards";
import { applyClaimDailyRewardMutation } from "@/lib/game/production/engine/mutators/rewards";
import type { GameState } from "@/lib/game/shared/types/types";
import type { ActionResponse } from "../shared/actionTypes";
import { getDbClient } from "@/lib/db/access";
import { getCurrentUtcDateISO } from "@/lib/auth/serverTime";
import {
  getStreakMultiplier,
  WEEKLY_DAILY_REWARDS,
} from "@/lib/game/config/configCache";
import {
  recordDailyRewardClaim,
  upsertUserStreakFromClaim,
} from "@/lib/db/game/dailyRewards";

/**
 * Server-authoritative daily reward claim handler.
 *
 * `gameState` is the server row's `full_state` (never the client body).
 * The UTC day comes from Postgres `now_iso()` (strict-ISO validated in
 * `getServerNowISO`) so the day boundary is host-TZ independent. The
 * validator enforces once-per-UTC-day and the streak position, and
 * computes the new streak; the mutator writes payout + streak into one
 * corrected-state patch persisted by the dispatcher's CAS write
 * (SERVER_TIME_AUDIT T8).
 *
 * Analytics rows (`daily_rewards`, `user_streaks`) are returned as an
 * `afterCommit` effect: the dispatcher runs them only after the CAS save
 * succeeded, non-blocking for the response.
 */
export async function handleClaimDailyRewardAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
  userId: string,
): Promise<ActionResponse> {
  const day = payload.day as number;
  if (typeof day !== "number") {
    return { valid: false, error: "Missing 'day' number in payload" };
  }

  // 1. Authoritative UTC date from Postgres (per BUG-074). Null covers
  //    RPC errors, empty data, and non-ISO payloads — fail closed (503).
  const supabase = getDbClient();
  if (!supabase) {
    return {
      valid: false,
      error: "Service role client unavailable",
      code: "SERVER_UNAVAILABLE",
      httpStatus: 503,
    };
  }
  const serverToday = await getCurrentUtcDateISO(supabase);
  if (serverToday == null) {
    return {
      valid: false,
      error: "Server time unavailable — refusing to claim daily reward",
      code: "SERVER_TIME_UNAVAILABLE",
      httpStatus: 503,
    };
  }

  // 2. Once-per-UTC-day gate, streak position, weekly reset (read-only).
  const validation = validateClaimDailyReward(day, gameState, {
    today: serverToday,
    template: WEEKLY_DAILY_REWARDS,
  });
  if (!validation.ok) {
    return {
      valid: false,
      error: validation.error,
      code: validation.code,
      ...(validation.code === "SERVER_TIME_UNAVAILABLE" ? { httpStatus: 503 } : {}),
    };
  }

  // Validator already confirmed the template slot exists.
  const template = WEEKLY_DAILY_REWARDS.find((r) => r.day === day);
  if (!template) {
    return {
      valid: false,
      error: `No reward template configured for day ${day}`,
      code: "DAILY_REWARD_NOT_CONFIGURED",
    };
  }

  // 3. Multiplier from the server-computed streak (includes today's
  //    claim), derived only from server-owned full_state + DB clock.
  const multiplier = getStreakMultiplier(validation.currentStreak);

  const corrected = applyClaimDailyRewardMutation(
    {
      day,
      rewardIdx: validation.rewardIdx,
      rewardResource: template.resource ?? null,
      claimDate: validation.claimDate,
      multiplier,
      // Template amount, NOT the stored slot amount.
      rewardAmountOverride: template.amount,
      weeklyRewards: validation.weeklyRewards,
      currentStreak: validation.currentStreak,
      longestStreak: validation.longestStreak,
      totalLogins: validation.totalLogins,
    },
    gameState,
  );

  // 4. Analytics: run only after the dispatcher's CAS save succeeded.
  const finalAmount = Math.floor(template.amount * multiplier);
  const afterCommit = () =>
    Promise.allSettled([
      recordDailyRewardClaim({
        userId,
        claimDate: validation.claimDate,
        dayOfStreak: validation.currentStreak,
        rewardDay: day,
        rewardType: template.type,
        rewardAmount: finalAmount,
        rewardResource: template.resource ?? null,
        streakMultiplier: multiplier,
        totalStreak: validation.currentStreak,
      }),
      upsertUserStreakFromClaim({
        userId,
        currentStreak: validation.currentStreak,
        longestStreak: validation.longestStreak,
        totalLogins: validation.totalLogins,
        lastClaimDate: validation.claimDate,
      }),
    ]).then((results) => {
      for (const r of results) {
        if (r.status === "rejected") {
          console.error(
            "[DailyRewardAPI] analytics write failed (non-blocking):",
            r.reason,
          );
        }
      }
    });

  return { valid: true, correctedState: corrected, afterCommit };
}
