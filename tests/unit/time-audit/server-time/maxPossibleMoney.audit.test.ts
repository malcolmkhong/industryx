// Time-audit (area 3/4): computeMaxPossibleMoney, used by
// /api/platform/cron/validate-ticks to detect gradual money inflation.
// A6 (fixed, T7): the bound was computed FROM the (possibly inflated)
// current money, so `state.money > maxPossible` could never be true. It is
// now anchored on a server-owned baseline (default 0).

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/game/production/productionCalculator", () => ({
  computeProduction: vi.fn(() => ({ canProduce: true, outputs: [{ resource: "iron", amount: 1 }] })),
  computePayout: vi.fn(() => ({ amountPerCycle: 100 })),
  computeEndgameIncome: vi.fn(() => ({ moneyPerTick: 1 })),
}));

vi.mock("@/lib/game/production/engine/serverEngine.server", () => ({
  buildMultipliersServer: vi.fn(() => ({})),
}));

import { computeMaxPossibleMoney } from "@/lib/game/server-time/serverTickValidator";
import type { GameConfig } from "@/lib/game/config/config";
import type { ServerGameData } from "@/lib/game/shared/types/types";

const CONFIG = { buildings: { ironExtractor: {} } } as unknown as GameConfig;

function state(money: number): ServerGameData {
  return {
    money,
    resources: { iron: 0 },
    buildings: [{ id: "b", type: "ironExtractor", level: 1, active: true }],
    payoutConfig: { basePayoutInterval: 100 },
  } as unknown as ServerGameData;
}

describe("time-audit: computeMaxPossibleMoney", () => {
  it("returns the baseline when no ticks elapsed", () => {
    expect(computeMaxPossibleMoney(state(42), 0, CONFIG, { baselineMoney: 42 })).toBe(42);
    // Default baseline is 0 — never the money under test.
    expect(computeMaxPossibleMoney(state(42), 0, CONFIG)).toBe(0);
  });

  it("anchors on the server-owned baseline, not on current money", () => {
    expect(computeMaxPossibleMoney(state(1e12), 10, CONFIG, { baselineMoney: 100 })).toBeCloseTo(133, 5);
  });

  it("rejects an invalid baseline (fail closed)", () => {
    expect(() => computeMaxPossibleMoney(state(0), 10, CONFIG, { baselineMoney: Number.NaN })).toThrow();
    expect(() => computeMaxPossibleMoney(state(0), 10, CONFIG, { baselineMoney: -1 })).toThrow();
  });

  it("scales linearly with elapsed ticks (per-tick 3 * 1.1 margin)", () => {
    expect(computeMaxPossibleMoney(state(0), 10, CONFIG)).toBeCloseTo(33, 5);
  });

  // A6 (fixed, T7) — the bound used to be `state.money + rate*ticks`,
  // anchored on the money value under test, so a player who inflated money
  // to 1e12 was never flagged. It is now `baseline + rate*ticks`.
  it("A6: flags money inflated far beyond what elapsed ticks allow", () => {
    const inflated = state(1e12);
    expect(inflated.money > computeMaxPossibleMoney(inflated, 60, CONFIG)).toBe(true);
  });
});
