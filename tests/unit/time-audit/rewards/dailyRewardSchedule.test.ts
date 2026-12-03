// T8 follow-up: the client's "which daily reward is claimable" view must be
// the server claim rule. `getClaimableDailyReward` is shared by the server
// validator and the UI (DailyRewardsPanel, DashboardPanel badge,
// useDailyLoginCheck); these tests pin the rule and prove parity.

import { describe, expect, it, vi } from "vitest";
import {
  getClaimableDailyReward,
  streakSlot,
  utcDateKeyFromMs,
} from "@/lib/game/progression/dailyRewards/dailyRewardSchedule";
import { validateClaimDailyReward } from "@/lib/game/production/engine/validators/rewards";
import type { DailyReward, LoginStreak } from "@/lib/game/shared/types/types";

vi.mock("@/lib/game/state/store", () => ({ useGameStore: vi.fn() }));
vi.mock("@/lib/game/config/configCache", () => ({ WEEKLY_DAILY_REWARDS: [] }));

const TEMPLATE = [1, 2, 3, 4, 5, 6, 7].map((day) => ({
  day,
  type: "money" as const,
  amount: day * 100,
}));
const TODAY = "2026-07-15";
const YESTERDAY = "2026-07-14";

function track(claimedThrough: number): DailyReward[] {
  return TEMPLATE.map((t) => ({ ...t, claimed: t.day <= claimedThrough }));
}

function streak(partial: Partial<LoginStreak>): LoginStreak {
  return {
    currentStreak: 0,
    longestStreak: 0,
    lastLoginDate: "",
    totalLogins: 0,
    weeklyRewards: [],
    ...partial,
  };
}

const CASES: Array<{ name: string; ls: LoginStreak | undefined; today: string | null }> = [
  { name: "new player (streak 0, empty track)", ls: streak({}), today: TODAY },
  { name: "no loginStreak at all", ls: undefined, today: TODAY },
  { name: "claimed yesterday, day 3", ls: streak({ currentStreak: 3, lastLoginDate: YESTERDAY, weeklyRewards: track(3) }), today: TODAY },
  { name: "claimed yesterday, day 7 → wrap", ls: streak({ currentStreak: 7, lastLoginDate: YESTERDAY, weeklyRewards: track(7) }), today: TODAY },
  { name: "claimed yesterday, streak 9", ls: streak({ currentStreak: 9, lastLoginDate: YESTERDAY, weeklyRewards: track(2) }), today: TODAY },
  { name: "missed a day", ls: streak({ currentStreak: 4, lastLoginDate: "2026-07-12", weeklyRewards: track(4) }), today: TODAY },
  { name: "claimed today", ls: streak({ currentStreak: 4, lastLoginDate: TODAY, weeklyRewards: track(4) }), today: TODAY },
  { name: "clock rollback", ls: streak({ currentStreak: 4, lastLoginDate: "2026-07-16", weeklyRewards: track(4) }), today: TODAY },
  { name: "legacy empty track mid-week", ls: streak({ currentStreak: 2, lastLoginDate: YESTERDAY, weeklyRewards: [] }), today: TODAY },
  { name: "slot already marked claimed", ls: streak({ currentStreak: 2, lastLoginDate: YESTERDAY, weeklyRewards: track(3) }), today: TODAY },
  { name: "unknown server date", ls: streak({ currentStreak: 2, lastLoginDate: YESTERDAY }), today: null },
  { name: "malformed server date", ls: streak({}), today: "2026-13-40" },
];

describe("getClaimableDailyReward — rule", () => {
  it("new player (streak 0, no lastLoginDate, empty track) can claim day 1 with a fresh track", () => {
    const s = getClaimableDailyReward(streak({}), TODAY, TEMPLATE);
    expect(s).toMatchObject({ status: "claimable", day: 1, nextStreak: 1 });
    if (s.status !== "claimable") throw new Error("unreachable");
    expect(s.weeklyRewards).toHaveLength(7);
    expect(s.weeklyRewards.every((r) => !r.claimed)).toBe(true);
  });

  it("yesterday's claim continues the streak: next slot, not the already-claimed one", () => {
    const s = getClaimableDailyReward(
      streak({ currentStreak: 3, lastLoginDate: YESTERDAY, weeklyRewards: track(3) }),
      TODAY,
      TEMPLATE,
    );
    expect(s).toMatchObject({ status: "claimable", day: 4, nextStreak: 4 });
  });

  it("wraps to a fresh week after day 7", () => {
    const s = getClaimableDailyReward(
      streak({ currentStreak: 7, lastLoginDate: YESTERDAY, weeklyRewards: track(7) }),
      TODAY,
      TEMPLATE,
    );
    expect(s).toMatchObject({ status: "claimable", day: 1, nextStreak: 8 });
    if (s.status !== "claimable") throw new Error("unreachable");
    expect(s.weeklyRewards.every((r) => !r.claimed)).toBe(true);
  });

  it("a missed day resets to day 1", () => {
    const s = getClaimableDailyReward(
      streak({ currentStreak: 4, lastLoginDate: "2026-07-12", weeklyRewards: track(4) }),
      TODAY,
      TEMPLATE,
    );
    expect(s).toMatchObject({ status: "claimable", day: 1, nextStreak: 1 });
  });

  it("once per UTC day: claimed today reports the claimed slot, nothing claimable", () => {
    const s = getClaimableDailyReward(
      streak({ currentStreak: 4, lastLoginDate: TODAY, weeklyRewards: track(4) }),
      TODAY,
      TEMPLATE,
    );
    expect(s).toEqual({ status: "claimed_today", day: 4 });
  });

  it("unknown / malformed date → time_unavailable (never guesses)", () => {
    expect(getClaimableDailyReward(streak({}), null, TEMPLATE)).toEqual({ status: "time_unavailable" });
    expect(getClaimableDailyReward(streak({}), "2026-02-30", TEMPLATE)).toEqual({ status: "time_unavailable" });
  });

  it("stored claim after today → clock_rollback", () => {
    const s = getClaimableDailyReward(streak({ currentStreak: 1, lastLoginDate: "2026-07-16" }), TODAY, TEMPLATE);
    expect(s).toEqual({ status: "clock_rollback" });
  });

  it("empty template → not_configured", () => {
    expect(getClaimableDailyReward(streak({}), TODAY, [])).toMatchObject({ status: "not_configured", day: 1 });
  });

  it("streakSlot / utcDateKeyFromMs helpers", () => {
    expect([0, 1, 6, 7, 8, 14, 15].map(streakSlot)).toEqual([1, 1, 6, 7, 1, 7, 1]);
    expect(utcDateKeyFromMs(Date.parse("2026-07-15T23:59:59.999Z"))).toBe("2026-07-15");
    expect(utcDateKeyFromMs(Number.NaN)).toBeNull();
    expect(utcDateKeyFromMs(null)).toBeNull();
  });
});

describe("getClaimableDailyReward — parity with the server validator", () => {
  for (const c of CASES) {
    it(`${c.name}: the server accepts exactly the day the client shows as claimable`, () => {
      const schedule = getClaimableDailyReward(c.ls, c.today, TEMPLATE);
      for (let day = 1; day <= 7; day++) {
        const server = validateClaimDailyReward(
          day,
          { loginStreak: c.ls },
          { today: c.today as string, template: TEMPLATE },
        );
        const clientSaysClaimable = schedule.status === "claimable" && schedule.day === day;
        expect(server.ok, `day ${day}`).toBe(clientSaysClaimable);
        if (server.ok && schedule.status === "claimable") {
          expect(server.currentStreak).toBe(schedule.nextStreak);
          expect(server.weeklyRewards).toEqual(schedule.weeklyRewards);
        }
      }
    });
  }

  it("old client formula ((currentStreak-1)%7)+1 picked an already-claimed / unclaimable day", () => {
    const ls = streak({ currentStreak: 3, lastLoginDate: YESTERDAY, weeklyRewards: track(3) });
    const oldDay = ((ls.currentStreak - 1) % 7) + 1;
    expect(validateClaimDailyReward(oldDay, { loginStreak: ls }, { today: TODAY, template: TEMPLATE }).ok).toBe(false);
    const s = getClaimableDailyReward(ls, TODAY, TEMPLATE);
    expect(s.status === "claimable" && s.day).toBe(4);
  });
});

describe("serverUtcDateKey — client date from the server clock sample", () => {
  it("derives the UTC day from the server anchor + monotonic elapsed time, never the device clock", async () => {
    const { serverUtcDateKey } = await import("@/lib/hooks/page/useDailyRewardSchedule");
    const anchor = { serverUtcMs: Date.parse("2026-07-15T23:59:30.000Z"), perfMs: 1_000 };
    expect(serverUtcDateKey(null, 5_000)).toBeNull();
    expect(serverUtcDateKey(anchor, null)).toBe("2026-07-15");
    expect(serverUtcDateKey(anchor, 1_000 + 20_000)).toBe("2026-07-15");
    expect(serverUtcDateKey(anchor, 1_000 + 31_000)).toBe("2026-07-16");
    // A perf reading older than the anchor is stale: use the anchor instant.
    expect(serverUtcDateKey(anchor, 0)).toBe("2026-07-15");
  });
});
