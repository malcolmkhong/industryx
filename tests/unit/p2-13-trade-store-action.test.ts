/**
 * tests/unit/p2-13-trade-store-action.test.ts
 *
 * P2-13 (BUILDING_PRODUCTION_AUDIT §10.6 P2, 2026-07-16):
 *   TradingPostPanel called `useGameStore.setState({ resources: ... })`
 *   directly after a trade, bypassing the action boundary (STO-003).
 *   Replaced with a new `applyTradeResources` store action that the
 *   component calls.
 *
 * This test pins:
 *   1. The panel no longer calls `useGameStore.setState` for trade
 *      resources.
 *   2. The panel calls the new `applyTradeResources` action.
 *   3. The action applies updated resources and bumps
 *      `stats.tradesCompleted` by one.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useGameStore } from "@/lib/game/state/store";

function readSource(relPath: string): string {
  return readFileSync(join(process.cwd(), "src", relPath), "utf8");
}

describe("P2-13 — TradingPostPanel routes through store action", () => {
  beforeEach(() => {
    // Reset the store to a stub so per-test state is isolated.
    useGameStore.setState(useGameStore.getInitialState(), true);
  });

  it("TradingPostPanel no longer calls useGameStore.setState for resources", () => {
    const content = readSource("components/game/TradingPostPanel.tsx");
    expect(content, "P2-13 incomplete — setState for resources still present").not.toMatch(
      /useGameStore\.setState\(\s*\{\s*resources:\s*serverResult/,
    );
  });

  it("TradingPostPanel calls applyTradeResources", () => {
    const content = readSource("components/game/TradingPostPanel.tsx");
    expect(content).toMatch(/applyTradeResources/);
  });

  it("applyTradeResources action exists on the store", () => {
    expect(typeof useGameStore.getState().applyTradeResources).toBe(
      "function",
    );
  });

  it("applyTradeResources applies resources and the server tradesCompleted", () => {
    const store = useGameStore.getState();
    store.applyTradeResources(
      { iron: 50, money: 0, ironPlate: 0, coal: 0 },
      7,
    );

    const after = useGameStore.getState();
    expect(after.resources.iron).toBe(50);
    expect(after.stats?.tradesCompleted).toBe(7);

    after.applyTradeResources(
      { iron: 60, money: 0, ironPlate: 0, coal: 0 },
      8,
    );
    expect(useGameStore.getState().resources.iron).toBe(60);
    expect(useGameStore.getState().stats?.tradesCompleted).toBe(8);
  });

  it("applyTradeResources never counts locally when the server value is missing or invalid", () => {
    const store = useGameStore.getState();
    store.applyTradeResources({ iron: 10, money: 0, ironPlate: 0, coal: 0 }, 3);
    useGameStore.getState().applyTradeResources({ iron: 11, money: 0, ironPlate: 0, coal: 0 });
    expect(useGameStore.getState().stats?.tradesCompleted).toBe(3);
    useGameStore.getState().applyTradeResources({ iron: 12, money: 0, ironPlate: 0, coal: 0 }, Number.NaN);
    expect(useGameStore.getState().stats?.tradesCompleted).toBe(3);
    useGameStore.getState().applyTradeResources({ iron: 13, money: 0, ironPlate: 0, coal: 0 }, -1);
    expect(useGameStore.getState().stats?.tradesCompleted).toBe(3);
  });

  it("TradingPostPanel passes the server tradesCompleted to the store", () => {
    const content = readSource("components/game/TradingPostPanel.tsx");
    expect(content).toMatch(/applyTradeResources\(\s*serverResult\.updatedResources,\s*serverResult\.tradesCompleted/);
  });
});
