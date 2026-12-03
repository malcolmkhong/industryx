/**
 * tests/api/game/state/sync-contract.test.ts
 *
 * POST /api/game/state/sync contract after time-audit T3 / T11:
 *   - clientStateVersion is required; != server version → 409, no persist,
 *     no cheat flag.
 *   - Tick-rate anti-cheat uses server-owned timestamps only.
 *   - Server row is authoritative: only the client-owned allow-list
 *     (trackedQuest, autoSellResources, blueprints) is merged.
 *   - game_speed is never written by sync.
 *   - Server-only summaries (_offlineSettlement, _action_history) are kept.
 *
 * Uses the REAL validateGameState and an in-memory server_game_state row
 * whose CAS honours state_version.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { state_version: number };

const db = vi.hoisted(() => ({
  row: null as (Record<string, unknown> & { state_version: number }) | null,
  flagCheatAttempt: vi.fn(),
  save: vi.fn(),
  loadLite: vi.fn(),
  syncPlayerProgress: vi.fn(),
}));

const SERVER_NOW_ISO = "2026-12-01T12:00:00.000Z";
const SERVER_NOW_MS = Date.parse(SERVER_NOW_ISO);

vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn().mockResolvedValue({
    ok: true,
    config: { buildings: {}, workers: {} },
  }),
}));

vi.mock("@/lib/game/config/configCache", () => ({
  BUILDING_DEFS: { iron_mine: {} },
}));

vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  VALID_RESOURCE_KEYS: new Set(["iron", "copper"]),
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

vi.mock("@/lib/db/access", () => ({
  getDbClient: vi.fn(() => ({ rpc: vi.fn(), from: vi.fn() })),
  requireDbClient: () => ({ from: vi.fn() }),
  isDbClientConfigured: vi.fn(() => true),
  createClient: vi.fn(async () => null),
  isSupabaseConfigured: vi.fn(() => true),
}));

vi.mock("@/lib/auth/verifyAuth", () => ({
  verifyAuthAndOwnership: vi.fn(async () => ({ success: true, userId: "user-1" })),
}));

vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { sync: "sync", presence: "presence" },
}));

vi.mock("@/lib/auth/admin", () => ({ isAdminUserDb: vi.fn(async () => false) }));

vi.mock("@/lib/auth/serverTime", () => ({
  getServerNowISOOrNull: vi.fn(async () => SERVER_NOW_ISO),
}));

vi.mock("@/lib/auth/gameStateValidator", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/auth/gameStateValidator")
  >("@/lib/auth/gameStateValidator");
  return {
    ...actual,
    logActionAsync: vi.fn(),
    isAccountLocked: vi.fn(async () => ({ locked: false })),
    flagCheatAttempt: db.flagCheatAttempt,
  };
});

vi.mock("@/lib/db/game/serverGameState", () => ({
  loadServerGameStateLite: db.loadLite,
  buildCompleteFullStateForServerRow: vi.fn(async (row: Row) => ({
    ...(row.full_state as Record<string, unknown>),
    money: row.money,
    gameTick: row.game_tick,
    gameSpeed: row.game_speed,
  })),
  isServerGameStateAvailable: vi.fn(() => true),
  initializeGuestGameState: vi.fn(async () => null),
  saveServerGameStateOptimistic: db.save,
  syncPlayerProgressGameState: db.syncPlayerProgress,
}));

process.env.CHECKSUM_SECRET =
  process.env.CHECKSUM_SECRET ?? "test-checksum-secret-for-unit-tests";

import { POST } from "@/app/api/game/state/sync/route";

const SERVER_VERSION = 7;

const serverFullState = {
  gameTick: 10_000,
  gameSpeed: 1,
  money: 1_000,
  totalMoneyEarned: 50_000,
  researchPoints: 10,
  buildings: [{ id: "b1", type: "iron_mine", level: 1 }],
  completedResearch: ["r1"],
  resources: { iron: 5 },
  workers: [],
  researchProgress: 3,
  activeResearch: "r2",
  activeEvents: [],
  pendingPayout: 0,
  loginStreak: { weeklyRewards: [{ day: 1, claimed: true }] },
  quests: [
    { id: "q1", claimed: true, completed: true },
    { id: "q2", claimed: false, completed: false },
  ],
  drones: {
    fleet: [{ id: "d1", status: "on_mission", missionEndTick: 12_000 }],
    completedMissions: 0,
    totalEarned: 0,
  },
  trackedQuest: null,
  autoSellResources: [],
  blueprints: [],
  lastOnlineTimestamp: SERVER_NOW_MS - 60_000,
  _offlineSettlement: {
    ticksApplied: 10,
    elapsedMs: 10_000,
    moneyEarned: 5,
    resourcesEarned: { iron: 1 },
    settledAt: "2026-12-01T11:59:50.000Z",
  },
  _action_history: ["req-1"],
};

function seedRow(over: Partial<Row> = {}): void {
  db.row = {
    user_id: "user-1",
    state_version: SERVER_VERSION,
    state_hash: "server-hash",
    game_tick: serverFullState.gameTick,
    game_speed: 1,
    money: serverFullState.money,
    last_tick_at: "2026-12-01T11:59:50.000Z",
    full_state: JSON.parse(JSON.stringify(serverFullState)),
    ...over,
  };
}

/** A client snapshot equal to the server state (honest, current version). */
function clientSnapshot(over: Record<string, unknown> = {}): Record<string, unknown> {
  const base = JSON.parse(JSON.stringify(serverFullState)) as Record<string, unknown>;
  delete base._offlineSettlement;
  delete base._action_history;
  return { ...base, ...over };
}

function syncRequest(body: Record<string, unknown>): Request {
  return new Request("http://localhost/api/game/state/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId: "user-1", ...body }),
  });
}

function persistedPatch(): Record<string, unknown> {
  expect(db.save).toHaveBeenCalledTimes(1);
  return db.save.mock.calls[0][2] as Record<string, unknown>;
}

describe("POST /api/game/state/sync — T3/T11 contract", () => {
  beforeEach(() => {
    seedRow();
    db.flagCheatAttempt.mockReset();
    db.syncPlayerProgress.mockReset();
    db.loadLite.mockReset();
    db.loadLite.mockImplementation(async () =>
      db.row ? JSON.parse(JSON.stringify(db.row)) : null,
    );
    db.save.mockReset();
    db.save.mockImplementation(
      async (_u: string, expected: number, patch: Record<string, unknown>) => {
        if (!db.row || db.row.state_version !== expected) return null;
        db.row = { ...db.row, ...patch } as Row;
        return db.row;
      },
    );
  });

  it("requires clientStateVersion (400 BASE_VERSION_REQUIRED, nothing loaded or saved)", async () => {
    const res = await POST(syncRequest({ gameState: clientSnapshot() }));
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe(
      "BASE_VERSION_REQUIRED",
    );
    expect(db.loadLite).not.toHaveBeenCalled();
    expect(db.save).not.toHaveBeenCalled();
  });

  it("rejects a non-integer clientStateVersion", async () => {
    const res = await POST(
      syncRequest({ gameState: clientSnapshot(), clientStateVersion: "7" }),
    );
    expect(res.status).toBe(400);
    expect(db.save).not.toHaveBeenCalled();
  });

  it("stale version → 409 with current server state, no persist", async () => {
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({ gameTick: 9_910, money: 10_000, buildings: [] }),
        clientStateVersion: 5,
      }),
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      code: string;
      serverState: { stateVersion: number; stateHash: string; fullState: Record<string, unknown> };
    };
    expect(body.code).toBe("STATE_VERSION_CONFLICT");
    expect(body.serverState.stateVersion).toBe(SERVER_VERSION);
    expect(body.serverState.stateHash).toBe("server-hash");
    expect(body.serverState.fullState.gameTick).toBe(10_000);
    expect(db.save).not.toHaveBeenCalled();
    expect(db.syncPlayerProgress).not.toHaveBeenCalled();
    expect(db.row!.state_version).toBe(SERVER_VERSION);
  });

  it("a version ahead of the server is a conflict too (no persist)", async () => {
    const res = await POST(
      syncRequest({ gameState: clientSnapshot(), clientStateVersion: 99 }),
    );
    expect(res.status).toBe(409);
    expect(db.save).not.toHaveBeenCalled();
  });

  it("no cheat flag on a stale tab with >=100 tick drift", async () => {
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({ gameTick: 9_850 }),
        clientStateVersion: 6,
      }),
    );
    expect(res.status).toBe(409);
    expect(db.flagCheatAttempt).not.toHaveBeenCalled();
  });

  it("forged client lastOnlineTimestamp is ignored by the tick-rate check", async () => {
    // last_tick_at is 10 s before server now; +1M ticks is impossible even
    // though the client claims a timestamp 30 years in the future.
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({
          gameTick: 1_000_000,
          lastOnlineTimestamp: SERVER_NOW_MS + 1e12,
        }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string; violations: string[] };
    expect(body.code).toBe("VALIDATION_FAILED");
    expect(body.violations.some((v) => /Tick rate too high/.test(v))).toBe(true);
    expect(db.flagCheatAttempt).toHaveBeenCalledTimes(1);
    expect(db.save).not.toHaveBeenCalled();
  });

  it("omitted client lastOnlineTimestamp cannot skip the tick-rate check", async () => {
    const snap = clientSnapshot({ gameTick: 1_000_000 });
    delete snap.lastOnlineTimestamp;
    const res = await POST(
      syncRequest({ gameState: snap, clientStateVersion: SERVER_VERSION }),
    );
    expect(res.status).toBe(400);
    expect(db.save).not.toHaveBeenCalled();
  });

  it("persists lastOnlineTimestamp from the DB clock, not the client", async () => {
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({ lastOnlineTimestamp: 1 }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(200);
    const fullState = persistedPatch().full_state as Record<string, unknown>;
    expect(fullState.lastOnlineTimestamp).toBe(SERVER_NOW_MS);
  });

  it("economy / timer / reward fields are not overwritten by the client", async () => {
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({
          gameTick: 10_005,
          money: 1_400,
          totalMoneyEarned: 50_400,
          researchPoints: 999,
          resources: { iron: 999 },
          researchProgress: 1e6,
          pendingPayout: 1e9,
          activeEvents: [{ id: "forged" }],
          loginStreak: { weeklyRewards: [{ day: 1, claimed: false }] },
          quests: [
            { id: "q1", claimed: false, completed: true },
            { id: "q2", claimed: false, completed: true },
          ],
          drones: {
            fleet: [{ id: "d1", status: "on_mission", missionEndTick: 0 }],
            completedMissions: 50,
            totalEarned: 1e9,
          },
        }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(200);
    const patch = persistedPatch();
    const fullState = patch.full_state as Record<string, unknown>;
    for (const key of [
      "gameTick",
      "money",
      "totalMoneyEarned",
      "researchPoints",
      "resources",
      "researchProgress",
      "pendingPayout",
      "activeEvents",
      "loginStreak",
      "quests",
      "drones",
      "buildings",
    ] as const) {
      expect(fullState[key], key).toEqual(
        (serverFullState as Record<string, unknown>)[key],
      );
    }
    expect(patch.money).toBe(1_000);
    expect(patch.game_tick).toBe(10_000);
    expect(patch.research_points).toBe(10);
    expect(patch.state_version).toBe(SERVER_VERSION + 1);
    expect(patch).not.toHaveProperty("last_tick_at");
    // CAS on the client's base version
    expect(db.save.mock.calls[0][1]).toBe(SERVER_VERSION);
    // legacy projection mirrors the persisted state
    expect(db.syncPlayerProgress).toHaveBeenCalledWith("user-1", fullState);
  });

  it("game_speed from the client is ignored (only set_game_speed may change it)", async () => {
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({ gameSpeed: 10 }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(200);
    const patch = persistedPatch();
    expect(patch).not.toHaveProperty("game_speed");
    expect((patch.full_state as Record<string, unknown>).gameSpeed).toBe(1);
    expect(db.row!.game_speed).toBe(1);
  });

  it("applies the client-owned allow-list (trackedQuest, autoSellResources, blueprints)", async () => {
    const blueprint = {
      id: "bp1",
      name: "Starter",
      buildings: [{ type: "iron_mine", count: 3 }],
      transportLines: [],
      savedAt: 123,
      shared: false,
      likes: 0,
      smuggled: "x",
    };
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({
          trackedQuest: "q2",
          autoSellResources: ["iron", "iron", "copper"],
          blueprints: [blueprint],
        }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { appliedFields: string[]; rejectedFields: string[] };
    expect(body.appliedFields.sort()).toEqual(
      ["autoSellResources", "blueprints", "trackedQuest"].sort(),
    );
    expect(body.rejectedFields).toEqual([]);
    const fullState = persistedPatch().full_state as Record<string, unknown>;
    expect(fullState.trackedQuest).toBe("q2");
    expect(fullState.autoSellResources).toEqual(["iron", "copper"]);
    const { smuggled: _smuggled, ...cleanBlueprint } = blueprint;
    expect(fullState.blueprints).toEqual([cleanBlueprint]);
  });

  it("invalid allow-listed values keep the server value", async () => {
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({
          trackedQuest: "no-such-quest",
          autoSellResources: ["INVENTORY_HACK"],
          blueprints: "nope",
        }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { rejectedFields: string[] };
    expect(body.rejectedFields.sort()).toEqual(
      ["autoSellResources", "blueprints", "trackedQuest"].sort(),
    );
    const fullState = persistedPatch().full_state as Record<string, unknown>;
    expect(fullState.trackedQuest).toBeNull();
    expect(fullState.autoSellResources).toEqual([]);
    expect(fullState.blueprints).toEqual([]);
  });

  it("server-only _offlineSettlement / _action_history are kept from the server row", async () => {
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({
          _offlineSettlement: {
            ticksApplied: 1e9,
            elapsedMs: 1e12,
            moneyEarned: 1e12,
            resourcesEarned: { iron: 1e9 },
            settledAt: "2099-01-01T00:00:00.000Z",
          },
          _action_history: [],
        }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(200);
    const fullState = persistedPatch().full_state as Record<string, unknown>;
    expect(fullState._offlineSettlement).toEqual(serverFullState._offlineSettlement);
    expect(fullState._action_history).toEqual(serverFullState._action_history);
  });

  it("a client cannot inject _offlineSettlement when the server has none", async () => {
    const { _offlineSettlement: _omit, ...withoutSettlement } = serverFullState;
    seedRow({ full_state: JSON.parse(JSON.stringify(withoutSettlement)) });
    const res = await POST(
      syncRequest({
        gameState: clientSnapshot({
          _offlineSettlement: { ticksApplied: 1, elapsedMs: 1, moneyEarned: 1e12 },
        }),
        clientStateVersion: SERVER_VERSION,
      }),
    );
    expect(res.status).toBe(200);
    const fullState = persistedPatch().full_state as Record<string, unknown>;
    expect(fullState).not.toHaveProperty("_offlineSettlement");
  });

  it("losing the CAS race returns 409 with the fresh server state", async () => {
    db.save.mockImplementationOnce(async () => {
      db.row = { ...db.row!, state_version: SERVER_VERSION + 1, game_tick: 10_010 };
      return null;
    });
    const res = await POST(
      syncRequest({ gameState: clientSnapshot(), clientStateVersion: SERVER_VERSION }),
    );
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      code: string;
      serverState: { stateVersion: number; fullState: { gameTick: number } };
    };
    expect(body.code).toBe("STATE_VERSION_CONFLICT");
    expect(body.serverState.stateVersion).toBe(SERVER_VERSION + 1);
    expect(body.serverState.fullState.gameTick).toBe(10_010);
    expect(db.syncPlayerProgress).not.toHaveBeenCalled();
  });
});
