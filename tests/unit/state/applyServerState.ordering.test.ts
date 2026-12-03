/**
 * Time audit T11: applyServerState ordering guard.
 *
 * Late server responses must not roll the store back; explicit baselines
 * (bootstrap, version-conflict recovery, stub store after sign-out) must
 * always apply. Versioned applies are broadcast so the cloud sync layer
 * can use the version as its save CAS base.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyServerState,
  resetToStubState,
  useGameStore,
} from "@/lib/game/state/store";
import {
  decideServerStateOrder,
  onServerStateVersionApplied,
  readResponseStateVersion,
} from "@/lib/game/state/serverStateOrdering";

describe("decideServerStateOrder (pure)", () => {
  const hydrated = { hydrated: true, gameTick: 200, stateVersion: 10 };

  it("accepts anything on a stub store or with reset", () => {
    expect(decideServerStateOrder({ ...hydrated, hydrated: false }, { gameTick: 1 }).apply).toBe(true);
    expect(decideServerStateOrder(hydrated, { gameTick: 1 }, { reset: true }).apply).toBe(true);
  });

  it("orders by state_version when both sides know it", () => {
    expect(decideServerStateOrder(hydrated, { gameTick: 300 }, { stateVersion: 9 })).toEqual({
      apply: false,
      reason: "older_state_version",
    });
    // Newer version wins even with a lower tick (e.g. admin restore).
    expect(decideServerStateOrder(hydrated, { gameTick: 50 }, { stateVersion: 11 }).apply).toBe(true);
  });

  it("falls back to gameTick: lower is dropped, equal is accepted", () => {
    const noVersion = { ...hydrated, stateVersion: null };
    expect(decideServerStateOrder(noVersion, { gameTick: 199 }).apply).toBe(false);
    expect(decideServerStateOrder(noVersion, { gameTick: 200 }).apply).toBe(true);
    expect(decideServerStateOrder(noVersion, { money: 5 }).apply).toBe(true);
  });

  it("reads stateVersion / state_version from a response body", () => {
    expect(readResponseStateVersion({ stateVersion: 4 })).toBe(4);
    expect(readResponseStateVersion({ state_version: 7 })).toBe(7);
    expect(readResponseStateVersion({ stateVersion: "4" })).toBeNull();
    expect(readResponseStateVersion({ stateVersion: -1 })).toBeNull();
    expect(readResponseStateVersion(null)).toBeNull();
  });
});

describe("applyServerState ordering (store)", () => {
  const versions: Array<[number, boolean]> = [];
  let unsubscribe: () => void = () => {};

  beforeEach(() => {
    resetToStubState();
    versions.length = 0;
    unsubscribe = onServerStateVersionApplied((v, { reset }) => {
      versions.push([v, reset]);
    });
  });

  afterEach(() => {
    unsubscribe();
    vi.restoreAllMocks();
  });

  it("drops a late live-tick response after a newer action response", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(applyServerState({ gameTick: 200, money: 500 }, undefined, { reset: true })).toBe(true);
    expect(applyServerState({ gameTick: 150, money: 9_500 })).toBe(false);
    expect(useGameStore.getState().money).toBe(500);
  });

  it("drops an older state_version and broadcasts accepted versions", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    applyServerState({ gameTick: 100 }, undefined, { reset: true, stateVersion: 5 });
    applyServerState({ gameTick: 120, money: 1 }, undefined, { stateVersion: 7 });
    expect(applyServerState({ gameTick: 130, money: 2 }, undefined, { stateVersion: 6 })).toBe(false);
    expect(useGameStore.getState().money).toBe(1);
    expect(versions).toEqual([
      [5, true],
      [7, false],
    ]);
  });

  it("reset installs an older baseline (bootstrap / conflict recovery)", () => {
    applyServerState({ gameTick: 500 }, undefined, { reset: true, stateVersion: 9 });
    expect(applyServerState({ gameTick: 10 }, undefined, { reset: true, stateVersion: 2 })).toBe(true);
    expect(useGameStore.getState().gameTick).toBe(10);
  });

  it("a stub store (sign-out / account switch) accepts the next user's lower tick", () => {
    applyServerState({ gameTick: 500 }, undefined, { reset: true, stateVersion: 9 });
    resetToStubState();
    expect(applyServerState({ gameTick: 3 }, undefined, { stateVersion: 1 })).toBe(true);
    expect(useGameStore.getState().gameTick).toBe(3);
  });

  it("never surfaces server-internal keys such as _offlineSettlement", () => {
    applyServerState(
      { gameTick: 1, _offlineSettlement: { settledAt: "x" } },
      undefined,
      { reset: true },
    );
    expect("_offlineSettlement" in useGameStore.getState()).toBe(false);
  });
});
