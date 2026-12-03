/**
 * Time audit — area 7 integration, findings S7 + S9.
 *
 * Calls the real POST /api/game/state/sync handler with the REAL
 * validateGameState and an in-memory server_game_state row whose CAS
 * honours state_version.
 *
 * S9: the route CASes on the state_version it read itself a few ms earlier,
 *     not on a base version supplied by (and owned by) the client snapshot.
 *     So the CAS can never detect that the CLIENT snapshot is stale — any
 *     live-tick / action / offline settlement committed since the client
 *     last hydrated is silently overwritten by the older full_state.
 *
 * Fixed (T3): the route requires `clientStateVersion`, answers 409 with the
 * authoritative state when it is not the current version (no persist, no
 * cheat flag), and CASes on the client's base version.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown> & { state_version: number };

const db = vi.hoisted(() => ({
  row: null as (Record<string, unknown> & { state_version: number }) | null,
  flagCheatAttempt: vi.fn(),
}));

vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn().mockResolvedValue({
    ok: true,
    config: { buildings: {}, workers: {} },
  }),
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
  getServerNowISOOrNull: vi.fn(async () => "2026-12-01T12:00:00.000Z"),
}));

vi.mock("@/lib/auth/gameStateValidator", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/gameStateValidator")>(
    "@/lib/auth/gameStateValidator",
  );
  return {
    ...actual,
    logActionAsync: vi.fn(),
    isAccountLocked: vi.fn(async () => ({ locked: false })),
    flagCheatAttempt: db.flagCheatAttempt,
  };
});

vi.mock("@/lib/db/game/serverGameState", () => ({
  loadServerGameStateForDeltaCheck: vi.fn(async () =>
    db.row ? JSON.parse(JSON.stringify(db.row)) : null,
  ),
  loadServerGameStateLite: vi.fn(async () => db.row),
  buildCompleteFullStateForServerRow: vi.fn(async (row: Row) => row.full_state),
  isServerGameStateAvailable: vi.fn(() => true),
  initializeGuestGameState: vi.fn(async () => null),
  saveServerGameStateOptimistic: vi.fn(
    async (_u: string, expected: number, patch: Record<string, unknown>) => {
      if (!db.row || db.row.state_version !== expected) return null;
      db.row = { ...db.row, ...patch } as Row;
      return db.row;
    },
  ),
  syncPlayerProgressGameState: vi.fn(async () => undefined),
}));

vi.mock("@/lib/db/game/serverGameStatePayload", () => ({
  asFullState: (v: unknown) => v,
  stripUIFields: (v: Record<string, unknown>) => ({ ...v }),
}));

process.env.CHECKSUM_SECRET =
  process.env.CHECKSUM_SECRET ?? "test-checksum-secret-for-unit-tests";

import { POST } from "@/app/api/game/state/sync/route";

const tickedServerState = {
  gameTick: 10_000,
  gameSpeed: 1,
  money: 1_000,
  totalMoneyEarned: 50_000,
  researchPoints: 0,
  buildings: [{ id: "b1", type: "iron_mine" }],
  completedResearch: [],
  resources: {},
  workers: [],
};

function seedRow(): void {
  db.row = {
    user_id: "user-1",
    state_version: 7,
    game_tick: tickedServerState.gameTick,
    last_tick_at: "2026-12-01T11:59:50.000Z",
    full_state: { ...tickedServerState },
  };
}

function syncRequest(
  gameState: Record<string, unknown>,
  clientStateVersion: number,
): Request {
  return new Request("http://localhost/api/game/state/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId: "user-1", gameState, clientStateVersion }),
  });
}

describe("time-audit S7/S9 — stale tab sync cannot overwrite authoritative state", () => {
  beforeEach(() => {
    seedRow();
    db.flagCheatAttempt.mockClear();
  });

  // Fixed (T3): stale snapshot (hydrated at v5, 90 ticks behind, before the
  // purchase of b1) must not replace the v7 server row.
  it("refuses a save built on an older state version", async () => {
    const stale = {
      ...tickedServerState,
      gameTick: 9_910,
      money: 10_000,
      buildings: [],
    };
    const res = await POST(syncRequest(stale, 5));
    expect(res.status).toBe(409);
    const body = (await res.json()) as {
      code: string;
      serverState: { stateVersion: number; fullState: { gameTick: number } };
    };
    expect(body.code).toBe("STATE_VERSION_CONFLICT");
    expect(body.serverState.stateVersion).toBe(7);
    expect(body.serverState.fullState.gameTick).toBe(10_000);
    expect((db.row!.full_state as { gameTick: number }).gameTick).toBe(10_000);
    expect(db.row!.game_tick).toBe(10_000);
    expect(db.row!.state_version).toBe(7);
  });

  // Fixed (T11/S8): a legitimately stale tab 150 ticks behind gets a 409,
  // not a cheat flag.
  it("does not raise a cheat flag for a stale (non-tampered) tab", async () => {
    const stale = { ...tickedServerState, gameTick: 9_850 };
    const res = await POST(syncRequest(stale, 6));
    expect(res.status).toBe(409);
    expect(db.flagCheatAttempt).not.toHaveBeenCalled();
  });

  it("a current-version snapshot keeps server economy and advances the version", async () => {
    const current = {
      ...tickedServerState,
      money: 9_999_999,
      buildings: [],
      autoSellResources: [],
    };
    const res = await POST(syncRequest(current, 7));
    expect(res.status).toBe(200);
    expect(db.row!.state_version).toBe(8);
    expect(db.row!.money).toBe(1_000);
    expect(db.row!.game_tick).toBe(10_000);
    expect((db.row!.full_state as { buildings: unknown[] }).buildings).toHaveLength(1);
    // last_tick_at stays owned by settlement paths
    expect(db.row!.last_tick_at).toBe("2026-12-01T11:59:50.000Z");
  });
});
