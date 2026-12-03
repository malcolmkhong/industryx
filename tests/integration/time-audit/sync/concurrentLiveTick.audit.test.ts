/**
 * Time audit — areas 7/10 integration, finding S10 (+ control for no
 * double-apply).
 *
 * Two live-tick POSTs for the same user (two devices, or leader election
 * failing between tabs) both read server_game_state at state_version 1
 * before either writes. Real route + real applyElapsedServerTime; the DB
 * is an in-memory row with a state_version CAS identical to
 * saveServerGameStateOptimistic (`.eq("state_version", expected)`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  full_state: Record<string, unknown>;
  game_tick: number;
  game_speed: number;
  state_version: number;
  last_tick_at: string;
  is_locked: boolean;
  lock_reason: null;
};

const db = vi.hoisted(() => ({
  row: null as Row | null,
  pendingLoads: [] as Array<() => void>,
  barrier: 1,
  /** Concurrent foreign writes injected right before our CAS. */
  interfere: 0,
  /** Simulate a real DB failure (update returns no row, version unchanged). */
  failWrites: false,
}));

const NOW = "2026-12-01T12:00:10.000Z";

vi.mock("@/lib/auth/verifyAuth", () => ({
  verifyAuth: vi.fn(async () => ({ success: true, userId: "user-1" })),
}));
vi.mock("@/lib/db/auth/bootstrapRpcs.server", () => ({
  callBootstrapGuest: vi.fn(),
  rowErrorCode: vi.fn(() => null),
}));
vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { serverTick: { maxRequests: 12, windowMs: 60_000, failClosed: true } },
}));
vi.mock("@/lib/game/production/observability", () => ({
  recordTickResponse: vi.fn(),
}));
// Cursor-aware stub of the real tick math (1 tick per second at 1x): a
// retry after the winner moved the cursor sees no elapsed time.
vi.mock("@/lib/auth/applyElapsedTicks", () => ({
  applyElapsedTicks: vi.fn(async (state: { gameTick: number }, lastTickAt: string) => {
    const ticks = Math.max(0, Math.floor((Date.parse(NOW) - Date.parse(lastTickAt)) / 1000));
    return {
      state: { ...state, gameTick: state.gameTick + ticks },
      elapsedTicks: ticks,
      serverNow: NOW,
      nextTickAt: new Date(Date.parse(lastTickAt) + ticks * 1000).toISOString(),
      settlement: null,
      productionSnapshot: null,
    };
  }),
}));
vi.mock("@/lib/auth/gameStateValidator", () => ({
  extractValidatedSaveFields: vi.fn(() => ({})),
}));
vi.mock("@/lib/db/game/serverGameStatePayload", () => ({
  asFullState: (v: unknown) => v,
  stripUIFields: (v: Record<string, unknown>) => ({ ...v }),
}));
vi.mock("@/lib/game/production/snapshot/marketSupplyProjection", () => ({
  buildMarketSupplyProjection: vi.fn(() => ({})),
}));
vi.mock("@/lib/game/actions/server/shared/denormalizedStatePatch", () => ({
  buildDenormalizedStatePatchFields: vi.fn((s: { gameTick: number }) => ({
    game_tick: s.gameTick,
  })),
}));
vi.mock("@/lib/db/game/serverGameState", () => ({
  isServerGameStateAvailable: vi.fn(() => true),
  loadServerGameStateForAction: vi.fn(async () => {
    const snap = JSON.parse(JSON.stringify(db.row));
    // barrier: hold every load until `barrier` readers have arrived, so
    // all concurrent requests read the same state_version.
    await new Promise<void>((resolve) => {
      db.pendingLoads.push(resolve);
      if (db.pendingLoads.length >= db.barrier) {
        db.pendingLoads.splice(0).forEach((r) => r());
        // Only the first concurrent reads are synchronized; re-reads
        // after a lost CAS proceed immediately.
        db.barrier = 1;
      }
    });
    return snap;
  }),
  saveServerGameStateOptimistic: vi.fn(
    async (_u: string, expected: number, patch: Partial<Row>) => {
      if (!db.row || db.failWrites) return null;
      if (db.interfere > 0) {
        db.interfere -= 1;
        db.row = { ...db.row, state_version: db.row.state_version + 1 };
      }
      if (db.row.state_version !== expected) return null;
      db.row = { ...db.row, ...patch } as Row;
      return JSON.parse(JSON.stringify(db.row));
    },
  ),
}));

import { POST } from "@/app/api/game/state/live-tick/route";

function req(): Request {
  return new Request("http://localhost/api/game/state/live-tick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId: "d1" }),
  });
}

beforeEach(() => {
  db.row = {
    full_state: { gameTick: 100 },
    game_tick: 100,
    game_speed: 1,
    state_version: 1,
    last_tick_at: "2026-12-01T12:00:00.000Z",
    is_locked: false,
    lock_reason: null,
  };
  db.pendingLoads = [];
  db.barrier = 2;
  db.interfere = 0;
  db.failWrites = false;
});

describe("time-audit S10 — concurrent live-tick for one user", () => {
  it("CAS prevents double-applying the same elapsed window (loser re-reads, settles 0 ticks)", async () => {
    const [a, b] = await Promise.all([POST(req()), POST(req())]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((db.row!.full_state as { gameTick: number }).gameTick).toBe(110);
    expect(db.row!.state_version).toBe(2);
    expect(db.row!.last_tick_at).toBe(NOW);
  });

  // FIXED S10/T11: the CAS loser re-reads and retries instead of 503.
  it("CAS loser gets the fresh state with its stateVersion, not 503", async () => {
    const [a, b] = await Promise.all([POST(req()), POST(req())]);
    const loser = a.status === 200 ? b : a;
    expect(loser.status).toBe(200);
    const body = (await loser.json()) as { ticksApplied: number; stateVersion: number; gameTick: number };
    expect(body.ticksApplied).toBe(0);
    expect(body.stateVersion).toBe(2);
    expect(body.gameTick).toBe(110);
  });

  it("returns a retryable 409 ELAPSED_TICK_CONFLICT when the retry also loses", async () => {
    db.barrier = 1;
    db.interfere = 2;
    const res = await POST(req());
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code?: string; stateVersion?: number };
    expect(body.code).toBe("ELAPSED_TICK_CONFLICT");
    expect(body.stateVersion).toBe(3);
  });

  it("keeps fail-closed 503 for a real DB write failure (version unchanged)", async () => {
    db.barrier = 1;
    db.failWrites = true;
    const res = await POST(req());
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe("ELAPSED_TICK_PERSIST_FAILED");
  });
});