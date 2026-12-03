// ============================================
// dailyRewardSchedule — the ONE pure daily-reward rule shared by the
// server validator (`production/engine/validators/rewards.ts`) and the
// client UI (DailyRewardsPanel, DashboardPanel badge, useDailyLoginCheck).
//
// Rules (SERVER_TIME_AUDIT T8):
//   1. `todayUtc` is a strict UTC calendar date (YYYY-MM-DD). Server side
//      it comes from the DB clock (`now_iso()`); client side from the
//      latest server time sample (serverClockStore). Unknown / malformed
//      → `time_unavailable` (never guess).
//   2. Once per UTC day: `lastLoginDate == todayUtc` → `claimed_today`;
//      `lastLoginDate > todayUtc` (DB clock rolled back) → `clock_rollback`.
//   3. Streak: `lastLoginDate == yesterday` → `currentStreak + 1`;
//      otherwise (missed day, first claim, unreadable date) → 1.
//   4. The only claimable slot is `((nextStreak - 1) % 7) + 1`.
//   5. Weekly track: rebuilt from the template (all unclaimed) whenever
//      the slot is day 1; a mid-week track missing the slot (legacy empty
//      track) is rebuilt with earlier days marked claimed.
//
// Pure: no clock reads, no I/O, no config reads — callers pass the date
// and the reward template. Safe to import from client and server code.
// ============================================

import type {
  DailyReward,
  LoginStreak,
} from "@/lib/game/shared/types/rewards";

export type DailyRewardTemplate = ReadonlyArray<Omit<DailyReward, "claimed">>;

export type DailyRewardSchedule =
  /** `day` can be claimed now; `weeklyRewards` is the track the claim uses. */
  | {
      status: "claimable";
      day: number;
      nextStreak: number;
      weeklyRewards: DailyReward[];
    }
  /** Today's reward was already claimed; `day` is the slot claimed today. */
  | { status: "claimed_today"; day: number }
  /** Stored claim date is after today (server clock rolled back). */
  | { status: "clock_rollback" }
  /** `todayUtc` is unknown or malformed — nothing can be decided. */
  | { status: "time_unavailable" }
  /** The template has no reward for the expected slot. */
  | { status: "not_configured"; day: number; nextStreak: number }
  /** The expected slot is already marked claimed on the stored track. */
  | { status: "slot_claimed"; day: number; nextStreak: number };

const UTC_DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

/** Strict `YYYY-MM-DD` that names a real calendar date. */
export function isUtcDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !UTC_DATE_KEY_RE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value
  );
}

/** Previous UTC calendar date. Pure UTC math, host TZ irrelevant. */
export function previousUtcDateKey(dateKey: string): string {
  const ms = Date.parse(`${dateKey}T00:00:00.000Z`);
  return new Date(ms - DAY_MS).toISOString().slice(0, 10);
}

/** UTC date key of an epoch-ms instant, or null when not finite. */
export function utcDateKeyFromMs(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  const date = new Date(ms);
  return Number.isFinite(date.getTime())
    ? date.toISOString().slice(0, 10)
    : null;
}

/** Weekly slot (1-7) of a streak length; streak <= 0 maps to day 1. */
export function streakSlot(streak: number): number {
  const s = Number.isInteger(streak) && streak > 0 ? streak : 1;
  return ((s - 1) % 7) + 1;
}

function positiveInt(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : 0;
}

function freshTrack(
  template: DailyRewardTemplate,
  claimedBefore: number,
): DailyReward[] {
  return template.map((t) => ({ ...t, claimed: t.day < claimedBefore }));
}

/**
 * Decide which daily reward (if any) can be claimed on `todayUtc`.
 * Mirrors the server claim rule exactly — the server validator is built
 * on this function, so client and server cannot drift.
 */
export function getClaimableDailyReward(
  loginStreak: Partial<LoginStreak> | null | undefined,
  todayUtc: string | null | undefined,
  template: DailyRewardTemplate,
): DailyRewardSchedule {
  if (!isUtcDateKey(todayUtc)) return { status: "time_unavailable" };

  const lastLoginDate = loginStreak?.lastLoginDate;
  const hasLastDate = isUtcDateKey(lastLoginDate);

  if (hasLastDate && lastLoginDate === todayUtc) {
    return {
      status: "claimed_today",
      day: streakSlot(positiveInt(loginStreak?.currentStreak)),
    };
  }
  if (hasLastDate && lastLoginDate > todayUtc) {
    return { status: "clock_rollback" };
  }

  const continues =
    hasLastDate && lastLoginDate === previousUtcDateKey(todayUtc);
  const nextStreak = continues
    ? positiveInt(loginStreak?.currentStreak) + 1
    : 1;
  const day = streakSlot(nextStreak);

  if (!template.some((t) => t.day === day)) {
    return { status: "not_configured", day, nextStreak };
  }

  const existing = Array.isArray(loginStreak?.weeklyRewards)
    ? loginStreak.weeklyRewards
    : [];
  let weeklyRewards: DailyReward[];
  if (day === 1) {
    weeklyRewards = freshTrack(template, 1);
  } else if (existing.some((r) => r?.day === day)) {
    weeklyRewards = existing.map((r) => ({ ...r }));
  } else {
    weeklyRewards = freshTrack(template, day);
  }

  const slot = weeklyRewards.find((r) => r.day === day);
  if (!slot || slot.claimed) {
    return { status: "slot_claimed", day, nextStreak };
  }

  return { status: "claimable", day, nextStreak, weeklyRewards };
}
