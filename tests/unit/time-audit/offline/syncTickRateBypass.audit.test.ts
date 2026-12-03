// Time-audit (area 8): /api/game/state/sync anti-cheat delta checks.
// Fixed (T3): the tick-rate check uses only server-owned timestamps and the
// route persists only allow-listed client-owned fields.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db/access", () => ({
  getDbClient: vi.fn(() => null),
  requireDbClient: vi.fn(),
  isDbClientConfigured: vi.fn(() => false),
}));
vi.mock("@/lib/db/admin/cheatInvestigations", () => ({
  enrichLatestInvestigation: vi.fn(),
  incrementCheatFlag: vi.fn(),
}));
vi.mock("@/lib/game/config/configCache", () => ({ BUILDING_DEFS: {} }));
vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  VALID_RESOURCE_KEYS: new Set(["iron"]),
  getGameLimits: vi.fn(() => ({
    maxMoney: 1e15,
    maxBuildings: 1000,
    maxBuildingLevel: 100,
    maxResearchPoints: 1e12,
    maxResourceAmount: 1e12,
    allowedGameSpeeds: [1, 2, 5, 10],
    maxTickRatePerSecond: 50,
  })),
}));

import { validateGameState } from "@/lib/auth/gameStateValidator";
import { mergeClientOwnedSyncFields } from "@/lib/auth/syncSnapshotPolicy";

const T0 = Date.parse("2026-07-15T00:00:00.000Z");
// Server "now" (DB clock) 60 s after the previous server stamp.
const SERVER_NOW = T0 + 60_000;

function snap(over: Record<string, unknown>): Record<string, unknown> {
  return {
    money: 100, totalMoneyEarned: 1000, researchPoints: 0, resources: { iron: 0 },
    gameSpeed: 1, buildings: [], completedResearch: [], ...over,
  };
}

describe("time-audit: sync tick-rate anti-cheat", () => {
  it("flags an impossible tick jump when the client sends an honest timestamp", async () => {
    const prev = snap({ gameTick: 1_000, lastOnlineTimestamp: T0 });
    const curr = snap({ gameTick: 1_000_000, lastOnlineTimestamp: T0 + 60_000 });
    const v = await validateGameState(curr, prev, { serverNowMs: SERVER_NOW });
    expect(v.riskLevel).toBe("critical");
  });

  // A7 (fixed, T3): the rate window is server-owned (previous server stamp →
  // DB now); the client's lastOnlineTimestamp is ignored.
  it("A7: forged future lastOnlineTimestamp cannot hide a 999k-tick jump", async () => {
    const prev = snap({ gameTick: 1_000, lastOnlineTimestamp: T0 });
    const curr = snap({ gameTick: 1_000_000, lastOnlineTimestamp: T0 + 1e12 });
    const v = await validateGameState(curr, prev, { serverNowMs: SERVER_NOW });
    expect(v.riskLevel).toBe("critical");
  });

  it("A7: omitted lastOnlineTimestamp cannot skip the tick-rate check", async () => {
    const prev = snap({ gameTick: 1_000, lastOnlineTimestamp: T0 });
    const curr = snap({ gameTick: 1_000_000 });
    const v = await validateGameState(curr, prev, { serverNowMs: SERVER_NOW });
    expect(v.riskLevel).toBe("critical");
  });

  it("A7: previousServerStampMs (last_tick_at) anchors the window over full_state", async () => {
    const prev = snap({ gameTick: 1_000, lastOnlineTimestamp: T0 - 1e9 });
    const curr = snap({ gameTick: 10_000 });
    const v = await validateGameState(curr, prev, {
      serverNowMs: SERVER_NOW,
      previousServerStampMs: T0,
    });
    // 9 000 ticks in 60 s = 150/s > 50/s
    expect(v.riskLevel).toBe("critical");
  });

  it("an honest tick rate passes", async () => {
    const prev = snap({ gameTick: 1_000, lastOnlineTimestamp: T0 });
    const curr = snap({ gameTick: 1_600, lastOnlineTimestamp: T0 + 1e12 });
    const v = await validateGameState(curr, prev, { serverNowMs: SERVER_NOW });
    expect(v.riskLevel).toBe("none");
  });

  // A11 (fixed, T3): time-gated reward state is server-owned. The sync route
  // persists the server row merged with an allow-list of client-owned
  // fields only, so un-claiming rewards / injecting pendingPayout / zeroing
  // drone timers in a snapshot never reaches the database.
  it("A11: sync cannot re-open already-claimed time-gated rewards", () => {
    const server = snap({
      gameTick: 1_000, lastOnlineTimestamp: T0, pendingPayout: 0,
      loginStreak: { weeklyRewards: [{ day: 1, claimed: true }] },
      quests: [{ id: "q1", claimed: true, completed: true }],
      drones: { fleet: [{ id: "d1", status: "on_mission", missionEndTick: 5_000 }] },
    });
    const forged = snap({
      gameTick: 1_010, lastOnlineTimestamp: T0 + 10_000, pendingPayout: 1e9,
      loginStreak: { weeklyRewards: [{ day: 1, claimed: false }] },
      quests: [{ id: "q1", claimed: false, completed: true }],
      drones: { fleet: [{ id: "d1", status: "on_mission", missionEndTick: 0 }] },
    });
    const { state } = mergeClientOwnedSyncFields(server, forged);
    expect(state.pendingPayout).toBe(0);
    expect(state.loginStreak).toEqual(server.loginStreak);
    expect(state.quests).toEqual(server.quests);
    expect(state.drones).toEqual(server.drones);
    expect(state.gameTick).toBe(1_000);
  });
});
