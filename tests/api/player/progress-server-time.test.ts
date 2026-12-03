/**
 * tests/api/player/progress-server-time.test.ts
 *
 * POST /api/player/progress (legacy cloud save):
 *   - passes the DB clock (serverNowMs) and the latest server-owned stamp
 *     (max of last_tick_at / last_saved_at) to validateGameState so the
 *     tick-rate check runs; fails closed when the DB clock is unavailable;
 *   - never persists the client snapshot wholesale: only the client-owned
 *     allow-list is merged onto the existing server full_state, server-owned
 *     fields (drones/missions, _offlineSettlement, payout, quests, stats,
 *     money, tick …) keep the server value;
 *   - writes with an optimistic state_version lock; no server row → 409.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DB_NOW = "2026-12-03T01:00:00.000Z";
let dbNow: string | null = DB_NOW;

const SERVER_FULL_STATE = {
  money: 100,
  gameTick: 10,
  gameSpeed: 1,
  quests: [{ id: "q1" }],
  trackedQuest: null,
  autoSellResources: [],
  stats: { tradesCompleted: 2 },
  pendingPayout: 0,
  researchQueue: [],
  drones: { fleet: [{ id: "d1", missionEndTick: 50, missionReward: 10 }], completedMissions: 0, totalEarned: 0 },
};

let serverRow: Record<string, unknown> | null = null;
let updateResult: { data: unknown; error: unknown } = { data: { state_version: 4 }, error: null };
const updates: Array<{ patch: Record<string, unknown>; eqs: Array<[string, unknown]> }> = [];
const ppUpserts: Array<Record<string, unknown>> = [];

function serverGameStateChain() {
  const eqs: Array<[string, unknown]> = [];
  let patch: Record<string, unknown> | null = null;
  const c: Record<string, unknown> = {};
  c.select = () => c;
  c.eq = (col: string, v: unknown) => {
    eqs.push([col, v]);
    return c;
  };
  c.update = (p: Record<string, unknown>) => {
    patch = p;
    return c;
  };
  c.single = async () => ({ data: serverRow, error: serverRow ? null : { code: "PGRST116" } });
  c.maybeSingle = async () => {
    updates.push({ patch: patch ?? {}, eqs });
    return updateResult;
  };
  return c;
}

function playerProgressChain() {
  const c: Record<string, unknown> = {};
  c.upsert = (row: Record<string, unknown>) => {
    ppUpserts.push(row);
    return c;
  };
  c.select = () => c;
  c.single = async () => ({ data: {}, error: null });
  return c;
}

vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({
    rpc: vi.fn(async (name: string) =>
      name === "now_iso" ? { data: dbNow, error: dbNow ? null : { message: "down" } } : { data: null, error: null },
    ),
    from: (t: string) => (t === "player_progress" ? playerProgressChain() : serverGameStateChain()),
  }),
}));
vi.mock("@/lib/auth/verifyAuth", () => ({
  verifyAuthAndOwnership: vi.fn(async () => ({ success: true, userId: "user-1" })),
}));
vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { player: { maxRequests: 20, windowMs: 60_000 } },
}));
const validateGameState = vi.fn();
vi.mock("@/lib/auth/gameStateValidator", () => ({
  validateGameState: (...a: unknown[]) => validateGameState(...a),
  extractValidatedSaveFields: (s: Record<string, unknown>) => ({
    money: Number(s.money),
    totalMoneyEarned: 0,
    researchPoints: 0,
    buildingsCount: 0,
    gameTick: Number(s.gameTick),
    gameSpeed: Number(s.gameSpeed),
  }),
  generateChecksum: vi.fn(() => "server-checksum"),
  logActionAsync: vi.fn(),
  isAccountLocked: vi.fn(async () => ({ locked: false })),
  flagCheatAttempt: vi.fn(async () => undefined),
}));

import { POST } from "@/app/api/player/progress/route";

const FORGED_CLIENT_STATE = {
  money: 9_999_999,
  gameTick: 12,
  gameSpeed: 10,
  trackedQuest: "q1",
  autoSellResources: ["iron"],
  stats: { tradesCompleted: 9999 },
  pendingPayout: 1e9,
  researchQueue: ["everything"],
  _offlineSettlement: { forged: true },
  drones: { fleet: [{ id: "d1", missionEndTick: 0, missionReward: 1e12, missionRewardSeal: "forged" }] },
  activeTab: "market",
};

async function save(gameState: Record<string, unknown> = FORGED_CLIENT_STATE) {
  return POST(
    new Request("http://localhost/api/player/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId: "user-1", gameState }),
    }),
  );
}

describe("POST /api/player/progress", () => {
  beforeEach(() => {
    dbNow = DB_NOW;
    serverRow = {
      full_state: SERVER_FULL_STATE,
      state_hash: "h",
      game_tick: 10,
      state_version: 3,
      money: 100,
      last_tick_at: "2026-12-03T00:50:00.000Z",
      last_saved_at: "2026-12-03T00:55:00.000Z",
    };
    updateResult = { data: { state_version: 4 }, error: null };
    updates.length = 0;
    ppUpserts.length = 0;
    validateGameState.mockReset();
    validateGameState.mockResolvedValue({ isValid: true, riskLevel: "none", violations: [], checksum: "c" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("passes the DB clock and the latest server stamp to validateGameState", async () => {
    const res = await save();
    expect(res.status).toBe(200);
    const options = validateGameState.mock.calls[0][2] as {
      serverNowMs: number;
      previousServerStampMs: number;
    };
    expect(options.serverNowMs).toBe(Date.parse(DB_NOW));
    expect(options.previousServerStampMs).toBe(Date.parse("2026-12-03T00:55:00.000Z"));
  });

  it("keeps every server-owned field and applies only client-owned fields", async () => {
    const res = await save();
    expect(res.status).toBe(200);
    expect(updates).toHaveLength(1);
    const persisted = updates[0].patch.full_state as Record<string, unknown>;

    // Server-owned: unchanged.
    expect(persisted.money).toBe(100);
    expect(persisted.gameTick).toBe(10);
    expect(persisted.gameSpeed).toBe(1);
    expect(persisted.stats).toEqual({ tradesCompleted: 2 });
    expect(persisted.pendingPayout).toBe(0);
    expect(persisted.researchQueue).toEqual([]);
    expect(persisted.drones).toEqual(SERVER_FULL_STATE.drones);
    expect(persisted).not.toHaveProperty("_offlineSettlement");
    expect(persisted).not.toHaveProperty("activeTab");

    // Client-owned allow-list: applied.
    expect(persisted.trackedQuest).toBe("q1");
    expect(persisted.autoSellResources).toEqual(["iron"]);

    // Denormalized columns are not written from the client.
    expect(updates[0].patch).not.toHaveProperty("money");
    expect(updates[0].patch).not.toHaveProperty("game_tick");
    expect(updates[0].patch).not.toHaveProperty("last_tick_at");
    expect(updates[0].patch.last_saved_at).toBe(DB_NOW);

    // player_progress mirror matches the persisted server state.
    expect(ppUpserts[0].game_state).toEqual(persisted);
  });

  it("uses an optimistic state_version lock", async () => {
    await save();
    expect(updates[0].patch.state_version).toBe(4);
    expect(updates[0].eqs).toContainEqual(["state_version", 3]);
  });

  it("returns 409 on a concurrent write (version moved)", async () => {
    updateResult = { data: null, error: null };
    const res = await save();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("STATE_VERSION_CONFLICT");
    expect(ppUpserts).toHaveLength(0);
  });

  it("does not create a server row from a client snapshot (409 NO_SERVER_STATE)", async () => {
    serverRow = null;
    const res = await save();
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("NO_SERVER_STATE");
    expect(updates).toHaveLength(0);
    expect(ppUpserts).toHaveLength(0);
  });

  it("fails closed (503) without validating or saving when the DB clock is unavailable", async () => {
    dbNow = null;
    const res = await save();
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("SERVER_TIME_UNAVAILABLE");
    expect(validateGameState).not.toHaveBeenCalled();
    expect(updates).toHaveLength(0);
  });

  it("rejects the save when validation reports a critical tick-rate violation", async () => {
    validateGameState.mockResolvedValue({
      isValid: false,
      riskLevel: "critical",
      violations: ["Tick rate too high: 999.0/s (max: 10/s)"],
      checksum: "c",
    });
    const res = await save();
    expect(res.status).toBe(400);
    expect(updates).toHaveLength(0);
  });
});
