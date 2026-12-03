// Time-audit (area 3): set_game_speed through the real command dispatcher.
// runActionCommand settles elapsed ticks first (bumping state_version) and
// then passes the ORIGINAL pre-settlement serverState to dispatchAction.
// handleSetGameSpeed CASes on that stale version.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const db = vi.hoisted(() => ({ version: 5, speed: 1 }));

vi.mock("@/lib/db/access", () => ({
  getDbClient: vi.fn(() => null),
  requireDbClient: vi.fn(),
  isDbClientConfigured: vi.fn(() => false),
}));

vi.mock("@/lib/game/actions/server/shared/loadActionContext", () => ({
  loadActionContext: vi.fn(async () => ({
    ok: true,
    context: {
      action: "set_game_speed",
      authUserId: "u1",
      config: {},
      payload: { speed: 10 },
      requestId: undefined,
      serverState: {
        state_version: 5, game_speed: 1, game_tick: 100, money: 0,
        last_tick_at: "2026-07-15T00:00:00.000Z", full_state: { gameTick: 100 },
      },
    },
  })),
}));

// Elapsed settlement applied 30 ticks and persisted state_version 6.
vi.mock("@/lib/game/actions/server/shared/elapsedTickPersistence", () => ({
  applyElapsedServerTime: vi.fn(async () => {
    db.version = 6;
    return {
      ok: true,
      elapsedTicks: 30,
      productionSnapshot: null,
      // Settled at :30.600 → 600 ms (0.6 tick at 1x) left behind the cursor.
      serverNow: "2026-07-15T00:00:30.600Z",
      activeServerState: {
        state_version: 6, game_speed: 1, game_tick: 130, money: 0,
        last_tick_at: "2026-07-15T00:00:30.000Z", full_state: { gameTick: 130 },
      },
    };
  }),
}));

// CAS emulation: succeeds only when expected version matches the row.
vi.mock("@/lib/db/game/serverGameState", () => ({
  saveServerGameStateOptimistic: vi.fn(async (_u: string, expected: number, patch: Record<string, unknown>) => {
    if (expected !== db.version) return null;
    db.version = Number(patch.state_version);
    if (typeof patch.game_speed === "number") db.speed = patch.game_speed;
    return { state_version: db.version, game_speed: db.speed };
  }),
}));

vi.mock("@/lib/game/actions/server/correctedStateResponse", () => ({
  finalizeActionResponse: vi.fn(({ result }: { result: unknown }) => NextResponse.json(result)),
}));

import { runActionCommand } from "@/lib/game/actions/server/commandDispatcher";

describe("time-audit: set_game_speed after elapsed settlement", () => {
  beforeEach(() => {
    db.version = 5;
    db.speed = 1;
  });

  it("elapsed ticks at the old speed are settled before the speed change", async () => {
    const { applyElapsedServerTime } = await import(
      "@/lib/game/actions/server/shared/elapsedTickPersistence"
    );
    await runActionCommand(new Request("http://x/api/game/actions/set-game-speed", { method: "POST" }));
    expect(applyElapsedServerTime).toHaveBeenCalled();
  });

  // FIXED A12 (T9): the dispatcher passes the post-settlement row, so the
  // CAS uses version 6 and succeeds.
  it("A12: speed change succeeds after a tick settlement bumped state_version", async () => {
    const res = await runActionCommand(new Request("http://x/api/game/actions/set-game-speed", { method: "POST" }));
    const body = (await res.json()) as { valid: boolean };
    expect(body.valid).toBe(true);
    expect(db.speed).toBe(10);
  });

  it("returns the post-write stateVersion and keeps full_state.gameSpeed in sync", async () => {
    const { saveServerGameStateOptimistic } = await import("@/lib/db/game/serverGameState");
    const res = await runActionCommand(new Request("http://x/api/game/actions/set-game-speed", { method: "POST" }));
    const body = (await res.json()) as { valid: boolean; stateVersion?: number };
    expect(body.stateVersion).toBe(7);
    const patch = (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[2] as {
      full_state?: { gameSpeed?: number; gameTick?: number };
    };
    expect(patch.full_state).toEqual({ gameTick: 130, gameSpeed: 10 });
  });

  // Item 11: the 600 ms sub-tick remainder settled at 1x must be worth the
  // same 0.6 tick at 10x → 60 ms behind settled_at, not 600 ms (6 ticks).
  it("rebases the sub-tick remainder onto the new speed", async () => {
    const { saveServerGameStateOptimistic } = await import("@/lib/db/game/serverGameState");
    await runActionCommand(new Request("http://x/api/game/actions/set-game-speed", { method: "POST" }));
    const patch = (saveServerGameStateOptimistic as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[2] as {
      last_tick_at?: string;
    };
    expect(patch.last_tick_at).toBe("2026-07-15T00:00:30.540Z");
  });
});
