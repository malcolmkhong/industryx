// T8: daily reward once-per-UTC-day gate, streak position, weekly reset,
// and streak persistence through the real handler + validator + mutator.
// The DB clock (`now_iso`) is the only time source; host clock / TZ must
// not matter.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const clock = vi.hoisted(() => ({ nowIso: "2026-07-15T10:00:00.000Z" as unknown }));

vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({
    rpc: async () => ({ data: clock.nowIso, error: null }),
  }),
}));
vi.mock("@/lib/game/config/configCache", () => ({
  getStreakMultiplier: (streak: number) =>
    streak >= 7 ? 3 : streak >= 5 ? 2 : streak >= 3 ? 1.5 : 1,
  WEEKLY_DAILY_REWARDS: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
    day,
    type: "money",
    amount: 100,
  })),
}));
vi.mock("@/lib/db/game/dailyRewards", () => ({
  recordDailyRewardClaim: vi.fn(async () => undefined),
  upsertUserStreakFromClaim: vi.fn(async () => undefined),
}));

import { handleClaimDailyRewardAction } from "@/lib/game/actions/server/handlers/rewards";
import type { GameState, LoginStreak } from "@/lib/game/shared/types/types";

type State = Partial<GameState>;

function newPlayer(): State {
  return {
    money: 0,
    totalMoneyEarned: 0,
    loginStreak: {
      currentStreak: 0,
      longestStreak: 0,
      lastLoginDate: "",
      totalLogins: 0,
      weeklyRewards: [],
    },
  };
}

async function claimAt(state: State, nowIso: string, day: number) {
  clock.nowIso = nowIso;
  const res = await handleClaimDailyRewardAction({ day }, state, "u1");
  const next: State = res.valid ? { ...state, ...res.correctedState } : state;
  return { res, next };
}

function streakOf(state: State): LoginStreak {
  return state.loginStreak as LoginStreak;
}

function utcDay(offsetDays: number): string {
  const ms = Date.parse("2026-07-15T10:00:00.000Z") + offsetDays * 86_400_000;
  return new Date(ms).toISOString();
}

describe("T8: daily reward once-per-UTC-day gate", () => {
  beforeEach(() => {
    clock.nowIso = "2026-07-15T10:00:00.000Z";
  });

  it("first claim of a new player is day 1 and seeds the weekly track from the template", async () => {
    const { res, next } = await claimAt(newPlayer(), utcDay(0), 1);
    expect(res.valid).toBe(true);
    const ls = streakOf(next);
    expect(ls.weeklyRewards).toHaveLength(7);
    expect(ls.weeklyRewards.filter((r) => r.claimed).map((r) => r.day)).toEqual([1]);
    expect(next.money).toBe(100);
  });

  it("rejects a second claim on the same UTC day (any slot, even just before midnight)", async () => {
    const first = await claimAt(newPlayer(), utcDay(0), 1);
    for (const day of [1, 2, 3, 7]) {
      const again = await claimAt(first.next, "2026-07-15T23:59:59.999Z", day);
      expect(again.res.valid).toBe(false);
      expect(again.res.code).toBe("DAILY_REWARD_ALREADY_CLAIMED_TODAY");
    }
  });

  it("accepts the next UTC day for the next slot (right after midnight)", async () => {
    const first = await claimAt(newPlayer(), "2026-07-15T23:59:59.999Z", 1);
    const second = await claimAt(first.next, "2026-07-16T00:00:00.000Z", 2);
    expect(second.res.valid).toBe(true);
    const ls = streakOf(second.next);
    expect(ls.currentStreak).toBe(2);
    expect(ls.lastLoginDate).toBe("2026-07-16");
  });

  it("rejects claiming a slot other than the streak position", async () => {
    const first = await claimAt(newPlayer(), utcDay(0), 1);
    const skip = await claimAt(first.next, utcDay(1), 3);
    expect(skip.res.valid).toBe(false);
    expect(skip.res.code).toBe("DAILY_REWARD_WRONG_DAY");
  });

  it("persists currentStreak, longestStreak, totalLogins and lastLoginDate", async () => {
    let s = newPlayer();
    for (let i = 0; i < 3; i++) {
      const r = await claimAt(s, utcDay(i), i + 1);
      expect(r.res.valid).toBe(true);
      s = r.next;
    }
    expect(streakOf(s)).toMatchObject({
      currentStreak: 3,
      longestStreak: 3,
      totalLogins: 3,
      lastLoginDate: "2026-07-17",
    });
  });

  it("a missed UTC day resets the streak to 1 and the weekly track to day 1", async () => {
    let s = newPlayer();
    for (let i = 0; i < 4; i++) s = (await claimAt(s, utcDay(i), i + 1)).next;
    // Skip utcDay(4); come back on utcDay(5).
    const wrong = await claimAt(s, utcDay(5), 5);
    expect(wrong.res.code).toBe("DAILY_REWARD_WRONG_DAY");
    const reset = await claimAt(s, utcDay(5), 1);
    expect(reset.res.valid).toBe(true);
    const ls = streakOf(reset.next);
    expect(ls.currentStreak).toBe(1);
    expect(ls.longestStreak).toBe(4);
    expect(ls.totalLogins).toBe(5);
    expect(ls.weeklyRewards.filter((r) => r.claimed).map((r) => r.day)).toEqual([1]);
  });

  it("after day 7 the next consecutive day restarts the track at day 1 and keeps the streak", async () => {
    let s = newPlayer();
    for (let i = 0; i < 7; i++) {
      const r = await claimAt(s, utcDay(i), i + 1);
      expect(r.res.valid).toBe(true);
      s = r.next;
    }
    const moneyBefore = s.money ?? 0;
    const day8 = await claimAt(s, utcDay(7), 1);
    expect(day8.res.valid).toBe(true);
    const ls = streakOf(day8.next);
    expect(ls.currentStreak).toBe(8);
    expect(ls.weeklyRewards.filter((r) => r.claimed).map((r) => r.day)).toEqual([1]);
    // Multiplier comes from the server-computed streak (8 -> 3x).
    expect((day8.next.money ?? 0) - moneyBefore).toBe(300);
  });

  it("multiplier ignores a stale stored currentStreak when the streak was broken", async () => {
    const s: State = {
      money: 0,
      totalMoneyEarned: 0,
      loginStreak: {
        currentStreak: 99,
        longestStreak: 99,
        lastLoginDate: "2026-07-10",
        totalLogins: 99,
        weeklyRewards: [],
      },
    };
    const r = await claimAt(s, utcDay(0), 1);
    expect(r.res.valid).toBe(true);
    expect(r.next.money).toBe(100); // 1x, not 3x
    expect(streakOf(r.next).currentStreak).toBe(1);
    expect(streakOf(r.next).longestStreak).toBe(99);
  });

  it("refuses when the stored lastLoginDate is after the DB date (clock rollback)", async () => {
    const s: State = {
      ...newPlayer(),
      loginStreak: { ...streakOf(newPlayer()), lastLoginDate: "2026-07-16", currentStreak: 1 },
    };
    const r = await claimAt(s, utcDay(0), 2);
    expect(r.res.valid).toBe(false);
    expect(r.res.code).toBe("DAILY_REWARD_CLOCK_ROLLBACK");
  });

  it.each([
    "garbage",
    "2026-07-15",
    "2026-02-30T10:00:00.000Z",
    "2026-07-15T10:00:00+00:00",
    "2026-07-15 10:00:00",
  ])("fails closed with 503 for a non-strict now_iso payload: %s", async (payload) => {
    const r = await claimAt(newPlayer(), payload, 1);
    expect(r.res.valid).toBe(false);
    expect(r.res.code).toBe("SERVER_TIME_UNAVAILABLE");
    expect(r.res.httpStatus).toBe(503);
  });
});

describe("T8: host timezone / host clock are irrelevant", () => {
  const originalTz = process.env.TZ;
  afterEach(() => {
    vi.useRealTimers();
    if (originalTz === undefined) delete process.env.TZ;
    else process.env.TZ = originalTz;
  });

  it.each(["Pacific/Kiritimati", "Pacific/Pago_Pago", "UTC", "Asia/Shanghai"])(
    "same gate decisions with TZ=%s and a skewed host clock",
    async (tz) => {
      process.env.TZ = tz;
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-07-13T03:00:00.000Z")); // host 2+ days off
      const first = await claimAt(newPlayer(), "2026-07-15T23:30:00.000Z", 1);
      expect(streakOf(first.next).lastLoginDate).toBe("2026-07-15");
      const same = await claimAt(first.next, "2026-07-15T23:59:00.000Z", 2);
      expect(same.res.code).toBe("DAILY_REWARD_ALREADY_CLAIMED_TODAY");
      const next = await claimAt(first.next, "2026-07-16T00:01:00.000Z", 2);
      expect(next.res.valid).toBe(true);
      expect(streakOf(next.next).currentStreak).toBe(2);
    },
  );
});
