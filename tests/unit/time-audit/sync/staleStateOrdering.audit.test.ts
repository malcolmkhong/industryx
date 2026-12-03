/**
 * Time audit — areas 7/10, findings S6 + S7 + S8.
 *
 * S6: applyServerState has no monotonic guard (no gameTick / state_version
 *     comparison). A live-tick response that was computed BEFORE an action
 *     but arrives AFTER the action response silently rolls the client store
 *     back (out-of-order responses).
 * S7: /api/game/state/sync accepts a full client snapshot whose gameTick is
 *     behind the server by < 100 ticks ("low" risk → saved). A stale,
 *     non-leader tab (or the out-of-order store from S6) therefore rolls the
 *     authoritative server_game_state back, undoing actions/ticks.
 * S8: the same stale tab with drift >= 100 ticks is classified "critical"
 *     → flagCheatAttempt → cheat_flag_count++ for a legitimate multi-tab user.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn().mockResolvedValue({
    ok: true,
    config: { buildings: {}, workers: {} },
  }),
}));

process.env.CHECKSUM_SECRET =
  process.env.CHECKSUM_SECRET ?? "test-checksum-secret-for-unit-tests";

import { applyServerState, useGameStore } from "@/lib/game/state/store";
import { validateGameState } from "@/lib/auth/gameStateValidator";
import { classifyClientBaseVersion } from "@/lib/auth/syncSnapshotPolicy";

describe("time-audit S6 — applyServerState ordering", () => {
  beforeEach(() => {
    useGameStore.setState({ hydrated: true, gameTick: 0, money: 0 } as never);
  });

  it("control: applies a newer server state", () => {
    applyServerState({ gameTick: 200, money: 500 });
    expect(useGameStore.getState().gameTick).toBe(200);
  });

  // FIXED (T11): applyServerState drops a state older than the applied one
  // (late live-tick at tick 150 vs action response at tick 200).
  it("ignores an older server state that arrives after a newer one", () => {
    applyServerState({ gameTick: 200, money: 500, buildings: [{ id: "b1" }] });
    applyServerState({ gameTick: 150, money: 9_500, buildings: [] });
    expect(useGameStore.getState().gameTick).toBe(200);
    expect(useGameStore.getState().money).toBe(500);
  });
});

describe("time-audit S7/S8 — stale full-state save vs authoritative server", () => {
  const server = {
    gameTick: 10_000,
    gameSpeed: 1,
    money: 1_000,
    totalMoneyEarned: 50_000,
    buildings: [{ id: "b1", type: "iron_mine" }],
    completedResearch: [],
    resources: {},
  };

  // Fixed (T3/T11): the sync route now gates on the client's declared base
  // state_version BEFORE running validateGameState. A snapshot built on an
  // older version is "stale" → 409 with the server state, nothing persisted,
  // no cheat flag. validateGameState itself still only sees snapshots that
  // claim the current version (route-level: tests/api/game/state/sync-contract).
  const SERVER_VERSION = 7;

  // S7: stale tab snapshot (hydrated at v5, 90 ticks behind, pre-purchase)
  // is rejected by the version gate instead of being saved.
  it("rejects a stale snapshot that rolls back ticks and an action", () => {
    const verdict = classifyClientBaseVersion(5, SERVER_VERSION);
    expect(verdict.kind).toBe("stale");
  });

  it("validator alone still rates the stale snapshot low/medium (version gate does the rejecting)", async () => {
    const staleTab = { ...server, gameTick: 9_910, money: 10_000, buildings: [] };
    const v = await validateGameState(staleTab, server);
    expect(["none", "low", "medium"]).toContain(v.riskLevel);
  });

  // S8: a legitimately stale tab 150 ticks behind is classified as a version
  // conflict (explained by version history), never reaching the
  // critical tick-backwards rule that raises cheat flags.
  it("does not classify a legitimately stale tab as a critical cheat", () => {
    const verdict = classifyClientBaseVersion(6, SERVER_VERSION);
    expect(verdict.kind).not.toBe("current");
    expect(verdict.kind).toBe("stale");
  });

  it("only a snapshot built on the current version proceeds to validation", () => {
    expect(classifyClientBaseVersion(SERVER_VERSION, SERVER_VERSION).kind).toBe("current");
    expect(classifyClientBaseVersion(SERVER_VERSION + 1, SERVER_VERSION).kind).toBe("ahead");
  });
});
