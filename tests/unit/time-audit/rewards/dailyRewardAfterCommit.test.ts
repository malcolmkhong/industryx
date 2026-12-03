// T8: daily-reward analytics (`daily_rewards`, `user_streaks`) are written
// only after the corrected state was persisted by the dispatcher's CAS
// save — never on a failed or lost save, and never on a rejected claim.
// Runs through the real command dispatcher + persistence + response.

import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  version: 5,
  saveMode: "ok" as "ok" | "fail" | "race",
  nowIso: "2026-07-15T10:00:00.000Z" as unknown,
  lastLoginDate: "2026-07-14",
  recordDailyRewardClaim: vi.fn(async () => undefined),
  upsertUserStreakFromClaim: vi.fn(async () => undefined),
}));

vi.mock("@/lib/db/access", () => ({
  getDbClient: vi.fn(() => ({
    rpc: async () => ({ data: h.nowIso, error: null }),
  })),
  requireDbClient: vi.fn(),
  isDbClientConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/db/game/dailyRewards", () => ({
  recordDailyRewardClaim: h.recordDailyRewardClaim,
  upsertUserStreakFromClaim: h.upsertUserStreakFromClaim,
}));

vi.mock("@/lib/game/config/configCache", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  WEEKLY_DAILY_REWARDS: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
    day,
    type: "money",
    amount: 100,
  })),
}));

vi.mock("@/lib/auth/gameStateValidator", () => ({
  logActionAsync: vi.fn(),
}));

function fullState() {
  return {
    gameTick: 100,
    money: 0,
    totalMoneyEarned: 0,
    loginStreak: {
      currentStreak: 1,
      longestStreak: 1,
      lastLoginDate: h.lastLoginDate,
      totalLogins: 1,
      weeklyRewards: [],
    },
  };
}

function row() {
  return {
    state_version: h.version,
    game_speed: 1,
    game_tick: 100,
    money: 0,
    last_tick_at: "2026-07-15T10:00:00.000Z",
    full_state: fullState(),
  };
}

vi.mock("@/lib/game/actions/server/shared/loadActionContext", () => ({
  loadActionContext: vi.fn(async () => ({
    ok: true,
    context: {
      action: "claim_daily_reward",
      authUserId: "u1",
      config: {},
      payload: { day: 2 },
      requestId: undefined,
      serverState: row(),
    },
  })),
}));

vi.mock("@/lib/game/actions/server/shared/elapsedTickPersistence", () => ({
  applyElapsedServerTime: vi.fn(async () => ({
    ok: true,
    elapsedTicks: 0,
    productionSnapshot: null,
    activeServerState: row(),
  })),
}));

vi.mock("@/lib/db/game/serverGameState", () => ({
  saveServerGameStateOptimistic: vi.fn(
    async (_u: string, expected: number, patch: Record<string, unknown>) => {
      if (h.saveMode === "fail") throw new Error("db down");
      if (h.saveMode === "race") {
        h.version = expected + 1; // another writer won
        return null;
      }
      if (expected !== h.version) return null;
      h.version = Number(patch.state_version);
      return { state_version: h.version };
    },
  ),
  loadServerGameStateForAction: vi.fn(async () => ({ state_version: h.version })),
}));

import { runActionCommand } from "@/lib/game/actions/server/commandDispatcher";
import { saveServerGameStateOptimistic } from "@/lib/db/game/serverGameState";

const request = () =>
  new Request("http://x/api/game/actions/claim-daily-reward", { method: "POST" });

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("T8: daily reward analytics only after a successful CAS save", () => {
  beforeEach(() => {
    h.version = 5;
    h.saveMode = "ok";
    h.nowIso = "2026-07-15T10:00:00.000Z";
    h.lastLoginDate = "2026-07-14";
    h.recordDailyRewardClaim.mockClear();
    h.upsertUserStreakFromClaim.mockClear();
    vi.mocked(saveServerGameStateOptimistic).mockClear();
  });

  it("successful save persists the streak in full_state and then writes analytics", async () => {
    const res = await runActionCommand(request());
    const body = (await res.json()) as Record<string, unknown>;
    expect(res.status).toBe(200);
    expect(body.valid).toBe(true);
    expect(body.stateVersion).toBe(6);
    expect("afterCommit" in body).toBe(false);
    expect("httpStatus" in body).toBe(false);

    const patch = vi.mocked(saveServerGameStateOptimistic).mock.calls.at(-1)?.[2] as {
      full_state: { loginStreak: Record<string, unknown> };
      state_version: number;
    };
    expect(patch.state_version).toBe(6);
    expect(patch.full_state.loginStreak).toMatchObject({
      currentStreak: 2,
      longestStreak: 2,
      totalLogins: 2,
      lastLoginDate: "2026-07-15",
    });

    await flush();
    expect(h.recordDailyRewardClaim).toHaveBeenCalledTimes(1);
    expect(h.upsertUserStreakFromClaim).toHaveBeenCalledWith(
      expect.objectContaining({ currentStreak: 2, lastClaimDate: "2026-07-15" }),
    );
  });

  it("failed save (DB error) returns 503 and writes no analytics", async () => {
    h.saveMode = "fail";
    const res = await runActionCommand(request());
    expect(res.status).toBe(503);
    await flush();
    expect(h.recordDailyRewardClaim).not.toHaveBeenCalled();
    expect(h.upsertUserStreakFromClaim).not.toHaveBeenCalled();
  });

  it("lost CAS race returns 409 and writes no analytics", async () => {
    h.saveMode = "race";
    const res = await runActionCommand(request());
    expect(res.status).toBe(409);
    await flush();
    expect(h.recordDailyRewardClaim).not.toHaveBeenCalled();
    expect(h.upsertUserStreakFromClaim).not.toHaveBeenCalled();
  });

  it("rejected claim (already claimed today) writes nothing", async () => {
    h.lastLoginDate = "2026-07-15";
    const res = await runActionCommand(request());
    const body = (await res.json()) as { valid: boolean; code?: string };
    expect(body.valid).toBe(false);
    expect(body.code).toBe("DAILY_REWARD_ALREADY_CLAIMED_TODAY");
    expect(saveServerGameStateOptimistic).not.toHaveBeenCalled();
    await flush();
    expect(h.recordDailyRewardClaim).not.toHaveBeenCalled();
  });

  it("malformed DB clock returns HTTP 503 (fail closed) and writes nothing", async () => {
    h.nowIso = "<html>502 Bad Gateway";
    const res = await runActionCommand(request());
    const body = (await res.json()) as { valid: boolean; code?: string };
    expect(res.status).toBe(503);
    expect(body.code).toBe("SERVER_TIME_UNAVAILABLE");
    expect(saveServerGameStateOptimistic).not.toHaveBeenCalled();
    await flush();
    expect(h.recordDailyRewardClaim).not.toHaveBeenCalled();
  });
});
