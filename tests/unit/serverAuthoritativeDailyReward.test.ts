// ============================================
// tests/unit/serverAuthoritativeDailyReward.test.ts
//
// Phase 6, action #8: server-authoritative daily reward.
//
// Two layers:
//   1. validateClaimDailyReward(day, state, { today, template }) -
//      read-only once-per-UTC-day + streak-position check
//   2. handleClaimDailyRewardAction(payload, state, userId) - server
//      handler that reads now_iso() RPC, computes UTC today/yesterday,
//      multiplies by streak multiplier, and mutates state.
//
// The handler is the source of truth for the actual payout amount. The
// validator only checks that the day is in [1,7] and the slot is
// unclaimed. Server-authoritative amount comes from WEEKLY_DAILY_REWARDS.
// ============================================

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  validateClaimDailyReward,
  applyClaimDailyRewardMutation,
} from "@/lib/game/production/engine/serverEngine.server";
import { handleClaimDailyRewardAction } from "@/lib/game/actions/server/handlers/rewards";
import type {
  GameState,
  DailyReward,
  LoginStreak,
} from "@/lib/game/shared/types/types";

// ─── Mocks ────────────────────────────────────────────────────────────

const mockServerToday = vi.hoisted(() => ({ value: "2026-08-05" }));
const mockWriteReward = vi.hoisted(() => vi.fn(async () => null));
const mockUpsertStreak = vi.hoisted(() => vi.fn(async () => null));
const HOIST_WEEKLY_DAILY_REWARDS = vi.hoisted(
  (): Array<{
    day: number;
    type: "money" | "researchPoints" | "resources" | "corporationPoints";
    amount: number;
    resource?: string;
  }> => ([
    { day: 1, type: "money", amount: 500 },
    { day: 2, type: "money", amount: 600 },
    { day: 3, type: "researchPoints", amount: 50 },
    { day: 4, type: "resources", amount: 100, resource: "iron" },
    { day: 5, type: "money", amount: 700 },
    { day: 6, type: "researchPoints", amount: 80 },
    { day: 7, type: "corporationPoints", amount: 100 },
  ]),
);

vi.mock("@/lib/db/access", () => ({

  // BUG-077: canonical boundary names mirror the legacy alias.
  getDbClient: vi.fn(() => ({ rpc: vi.fn(async (fn: string) => { if (fn === "now_iso") { return { data: `${mockServerToday.value}T12:00:00.000Z`, error: null }; } return { data: null, error: { message: `unknown rpc: ${fn}` } }; }), })),
  requireDbClient: () => ({ from: vi.fn() }),
  isDbClientConfigured: vi.fn(() => true),
  createClient: vi.fn(async () => null),

  isSupabaseConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/db/game/dailyRewards", () => ({
  recordDailyRewardClaim: mockWriteReward,
  upsertUserStreakFromClaim: mockUpsertStreak,
}));

vi.mock("@/lib/game/config/configCache", () => ({
  WEEKLY_DAILY_REWARDS: HOIST_WEEKLY_DAILY_REWARDS,
  getStreakMultiplier: vi.fn((streak: number) => {
    if (streak >= 7) return 3;
    if (streak >= 5) return 2;
    if (streak >= 3) return 1.5;
    return 1;
  }),
  BUILDING_DEFS: {},
  RESOURCE_META: {},
  WORKER_DEFS: {},
  TRANSPORT_DEFS: {},
  RESEARCH_TREE: [],
  AUTOMATION_UNLOCKS: [],
  PRESTIGE_BONUSES: [],
  RANK_THRESHOLDS: [],
  INITIAL_MARKET: [],
  CONTRACT_TEMPLATES: [],
  INITIAL_MEGA_PROJECTS: [],
  QUEST_DEFS: [],
  SEASONAL_EVENTS: [],
  TRADABLE_RESOURCE_IDS: [],
}));

// ─── Fixtures ──────────────────────────────────────────────────────────

function makeReward(overrides?: Partial<DailyReward>): DailyReward {
  return {
    day: 1,
    type: "money",
    amount: 500,
    claimed: false,
    ...overrides,
  } as DailyReward;
}

function makeStreak(overrides?: {
  currentStreak?: number;
  weeklyRewards?: DailyReward[];
  lastLoginDate?: string;
}): LoginStreak {
  return {
    currentStreak: overrides?.currentStreak ?? 1,
    longestStreak: 1,
    lastLoginDate: overrides?.lastLoginDate ?? "2026-08-04",
    totalLogins: 1,
    weeklyRewards: overrides?.weeklyRewards ?? [
      makeReward({ day: 1, type: "money", amount: 500 }),
      makeReward({ day: 2, type: "money", amount: 600 }),
      makeReward({ day: 3, type: "researchPoints", amount: 50 }),
      makeReward({ day: 4, type: "resources", resource: "iron", amount: 100 }),
      makeReward({ day: 5, type: "money", amount: 700 }),
      makeReward({ day: 6, type: "researchPoints", amount: 80 }),
      makeReward({ day: 7, type: "corporationPoints", amount: 100 }),
    ],
  };
}

function makeState(overrides?: {
  money?: number;
  totalMoneyEarned?: number;
  resources?: Record<string, number>;
  researchPoints?: number;
  loginStreak?: LoginStreak;
}): Partial<GameState> {
  return {
    money: overrides?.money ?? 1000,
    totalMoneyEarned: overrides?.totalMoneyEarned ?? 1000,
    gameTick: 100,
    researchPoints: overrides?.researchPoints ?? 0,
    resources: (overrides?.resources ?? { iron: 0 }) as Record<string, number>,
    loginStreak: overrides?.loginStreak ?? makeStreak(),
    prestigeState: {
      corporationPoints: 0,
      totalPrestiges: 0,
      megaFactoryUnlocked: false,
      bonuses: [],
    },
  };
}

// ─── Validator (once-per-UTC-day + streak position) ───────────────────

const CTX = { today: "2026-08-05", template: HOIST_WEEKLY_DAILY_REWARDS };

function streakFields(state: Partial<GameState>) {
  return {
    weeklyRewards: state.loginStreak!.weeklyRewards,
    currentStreak: 2,
    longestStreak: 2,
    totalLogins: 2,
  };
}

describe("validateClaimDailyReward (validator)", () => {
  it("accepts the streak-position day (yesterday streak 1 -> day 2)", () => {
    const state = makeState();
    const result = validateClaimDailyReward(2, state, CTX);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.rewardIdx).toBe(1);
      expect(result.currentStreak).toBe(2);
      expect(result.claimDate).toBe("2026-08-05");
    }
  });

  it("rejects day outside 1-7", () => {
    const state = makeState();
    expect(validateClaimDailyReward(0, state, CTX).ok).toBe(false);
    expect(validateClaimDailyReward(8, state, CTX).ok).toBe(false);
    expect(validateClaimDailyReward(-1, state, CTX).ok).toBe(false);
    expect(validateClaimDailyReward(1.5, state, CTX).ok).toBe(false);
  });

  it("rejects a day other than the streak position", () => {
    const result = validateClaimDailyReward(3, makeState(), CTX);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("DAILY_REWARD_WRONG_DAY");
  });

  it("rejects a day missing from the server template", () => {
    const result = validateClaimDailyReward(2, makeState(), {
      today: CTX.today,
      template: HOIST_WEEKLY_DAILY_REWARDS.filter((r) => r.day !== 2),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("No daily reward configured for day 2");
    }
  });

  it("rejects double-claim (slot already claimed)", () => {
    const state = makeState({
      loginStreak: makeStreak({
        weeklyRewards: [
          makeReward({ day: 1, claimed: true }),
          makeReward({ day: 2, claimed: true }),
        ],
      }),
    });
    const result = validateClaimDailyReward(2, state, CTX);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("already claimed");
    }
  });

  it("rejects a malformed server date key (fail closed)", () => {
    const result = validateClaimDailyReward(2, makeState(), {
      today: "<html>",
      template: HOIST_WEEKLY_DAILY_REWARDS,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("SERVER_TIME_UNAVAILABLE");
  });

  it("does NOT enforce reward.amount — handler owns the payout", () => {
    const state = makeState({
      loginStreak: makeStreak({
        weeklyRewards: [
          makeReward({ day: 1, claimed: true }),
          makeReward({ day: 2, type: "money", amount: 99999 }),
        ],
      }),
    });
    expect(validateClaimDailyReward(2, state, CTX).ok).toBe(true);
  });
});
// ─── Mutator (with server-authoritative override) ─────────────────────

describe("applyClaimDailyRewardMutation", () => {
  it("applies money reward using override (ignores state.amount)", () => {
    const state = makeState({
      loginStreak: makeStreak({
        weeklyRewards: [
          makeReward({ day: 1, type: "money", amount: 99999 }), // tampered
        ],
      }),
    });
    const result = applyClaimDailyRewardMutation(
      {
        day: 1,
        rewardIdx: 0,
        rewardResource: null,
        claimDate: "2026-08-05",
        multiplier: 1,
        rewardAmountOverride: 500, // server template
        ...streakFields(state),
      },
      state,
    );

    expect(result.money).toBe(1500); // 1000 + 500 (override wins)
    expect(result.totalMoneyEarned).toBe(1500);
  });

  it("applies researchPoints reward (day 3)", () => {
    const state = makeState();
    const result = applyClaimDailyRewardMutation(
      {
        day: 3,
        rewardIdx: 2,
        rewardResource: null,
        claimDate: "2026-08-05",
        multiplier: 1,
        rewardAmountOverride: 50,
        ...streakFields(state),
      },
      state,
    );
    expect(result.researchPoints).toBe(50);
    // money should not change for RP rewards
    expect(result.money).toBeUndefined();
  });

  it("applies resources reward (day 4, iron)", () => {
    const state = makeState({ resources: { iron: 50 } as Record<string, number> });
    const result = applyClaimDailyRewardMutation(
      {
        day: 4,
        rewardIdx: 3,
        rewardResource: "iron",
        claimDate: "2026-08-05",
        multiplier: 1,
        rewardAmountOverride: 100,
        ...streakFields(state),
      },
      state,
    );
    const resources = result.resources as Record<string, number>;
    expect(resources.iron).toBe(150);
  });

  it("day 7 grants $2000 bonus + corpPoints (override)", () => {
    const state = makeState();
    const result = applyClaimDailyRewardMutation(
      {
        day: 7,
        rewardIdx: 6,
        rewardResource: null,
        claimDate: "2026-08-05",
        multiplier: 1,
        rewardAmountOverride: 100,
        ...streakFields(state),
      },
      state,
    );
    const prestige = result.prestigeState as {
      corporationPoints: number;
    };
    expect(prestige.corporationPoints).toBe(100);
    expect(result.money).toBe(3000); // 1000 + 2000 (jackpot bonus)
    expect(result.totalMoneyEarned).toBe(3000);
  });

  it("multiplier scales the override amount", () => {
    const state = makeState();
    const result = applyClaimDailyRewardMutation(
      {
        day: 1,
        rewardIdx: 0,
        rewardResource: null,
        claimDate: "2026-08-05",
        multiplier: 2, // 5+ day streak
        rewardAmountOverride: 500,
        ...streakFields(state),
      },
      state,
    );
    expect(result.money).toBe(2000); // 1000 + (500 * 2)
  });

  it("marks reward.claimed = true in loginStreak.weeklyRewards", () => {
    const state = makeState();
    const result = applyClaimDailyRewardMutation(
      {
        day: 1,
        rewardIdx: 0,
        rewardResource: null,
        claimDate: "2026-08-05",
        multiplier: 1,
        rewardAmountOverride: 500,
        ...streakFields(state),
      },
      state,
    );
    const streak = result.loginStreak as LoginStreak;
    const reward1 = streak.weeklyRewards.find((r) => r.day === 1);
    expect(reward1?.claimed).toBe(true);
    const reward2 = streak.weeklyRewards.find((r) => r.day === 2);
    expect(reward2?.claimed).toBe(false);
  });

  it("sets lastLoginDate to claimDate (server UTC)", () => {
    const state = makeState();
    const result = applyClaimDailyRewardMutation(
      {
        day: 1,
        rewardIdx: 0,
        rewardResource: null,
        claimDate: "2026-08-05",
        multiplier: 1,
        rewardAmountOverride: 500,
        ...streakFields(state),
      },
      state,
    );
    expect((result.loginStreak as LoginStreak).lastLoginDate).toBe("2026-08-05");
  });
});

// ─── Handler (server-authoritative, async) ─────────────────────────────

describe("handleClaimDailyRewardAction (handler)", () => {
  beforeEach(() => {
    mockServerToday.value = "2026-08-05";
    mockWriteReward.mockClear();
    mockUpsertStreak.mockClear();
  });

  it("uses server time (now_iso RPC) — not client Date.now()", async () => {
    mockServerToday.value = "2026-08-15";
    const state = makeState({
      loginStreak: makeStreak({ lastLoginDate: "2026-08-14" }),
    });
    const result = await handleClaimDailyRewardAction(
      { day: 2 },
      state,
      "test-user",
    );
    expect(result.valid).toBe(true);
    expect((result.correctedState?.loginStreak as LoginStreak).lastLoginDate).toBe(
      "2026-08-15",
    );
  });

  it("applies server template amount, NOT state amount", async () => {
    // Missed day -> fresh streak, day 1, track rebuilt from template.
    const state = makeState({
      loginStreak: makeStreak({
        lastLoginDate: "2026-08-01",
        weeklyRewards: [
          makeReward({ day: 1, type: "money", amount: 99999 }), // tampered
        ],
      }),
    });
    const result = await handleClaimDailyRewardAction(
      { day: 1 },
      state,
      "test-user",
    );
    expect(result.valid).toBe(true);
    expect(result.correctedState?.money).toBe(1500); // 1000 + 500 (template)
  });

  it("rejects missing 'day' field", async () => {
    const state = makeState();
    const result = await handleClaimDailyRewardAction({}, state, "test-user");
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.error).toContain("Missing 'day'");
    }
  });

  it("rejects already-claimed slot (validator)", async () => {
    const state = makeState({
      loginStreak: makeStreak({
        weeklyRewards: [
          makeReward({ day: 1, claimed: true }),
          makeReward({ day: 2, claimed: true }),
        ],
      }),
    });
    const result = await handleClaimDailyRewardAction(
      { day: 2 },
      state,
      "test-user",
    );
    expect(result.valid).toBe(false);
    if (!result.valid) {
      expect(result.error).toContain("already claimed");
    }
  });

  it("analytics are deferred to afterCommit (never written by the handler itself)", async () => {
    const state = makeState({
      loginStreak: makeStreak({ lastLoginDate: "2026-08-04" }),
    });
    const result = await handleClaimDailyRewardAction(
      { day: 2 },
      state,
      "test-user",
    );
    expect(result.valid).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(mockWriteReward).not.toHaveBeenCalled();
    expect(mockUpsertStreak).not.toHaveBeenCalled();

    await result.afterCommit?.();
    expect(mockWriteReward).toHaveBeenCalledWith(
      expect.objectContaining({ claimDate: "2026-08-05", dayOfStreak: 2, rewardDay: 2 }),
    );
    expect(mockUpsertStreak).toHaveBeenCalledWith(
      expect.objectContaining({ currentStreak: 2, longestStreak: 2, totalLogins: 2 }),
    );
  });

  it("day 7 jackpot: server template $2000 bonus + corpPoints (7-day multiplier)", async () => {
    const state = makeState({
      loginStreak: {
        ...makeStreak({ currentStreak: 6, lastLoginDate: "2026-08-04" }),
        weeklyRewards: makeStreak().weeklyRewards.map((r) => ({
          ...r,
          claimed: r.day <= 6,
        })),
      },
    });
    const result = await handleClaimDailyRewardAction(
      { day: 7 },
      state,
      "test-user",
    );
    expect(result.valid).toBe(true);
    const prestige = result.correctedState?.prestigeState as {
      corporationPoints: number;
    };
    expect(prestige.corporationPoints).toBe(300); // 100 * 3x (streak 7)
    expect(result.correctedState?.money).toBe(3000); // 1000 + 2000 jackpot
  });
});