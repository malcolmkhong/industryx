// Time-audit (area 3): runServerTicks input guards and per-tick math.
// Downstream calculators are stubbed so each tick produces a known output.

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/game/production/engine/math/multipliers.server", () => ({
  buildMultipliersServer: vi.fn(() => ({ powerEfficiency: 1 })),
  buildWorkerDefsMap: vi.fn(() => ({})),
  getBuildingDef: vi.fn(() => ({ category: "extractor" })),
}));

vi.mock("@/lib/game/production/productionCalculator", () => ({
  computePowerGrid: vi.fn(() => ({
    totalProduction: 0, totalConsumption: 0, efficiency: 1, overload: false, fuelConsumption: [],
  })),
  computeProduction: vi.fn(() => ({
    canProduce: true, inputs: [], actualInputs: [],
    outputs: [{ resource: "iron", amount: 1 }, { resource: "money", amount: 2 }],
    efficiency: 1,
  })),
  computeEndgameIncome: vi.fn(() => ({ moneyPerTick: 0, researchPerTick: 0, corpPerTick: 0 })),
}));

vi.mock("@/lib/game/production/engine/tick/weatherTick", () => ({
  advanceWeatherTick: vi.fn(),
}));

vi.mock("@/lib/game/production/engine/tick/productionSnapshot", () => ({
  buildProductionSnapshotServer: vi.fn(() => ({ storageOverflow: {} })),
}));

import { runServerTicks } from "@/lib/game/production/engine/tick/runServerTicks";
import type { GameConfig } from "@/lib/game/config/types/gameConfig";
import type { ServerGameData } from "@/lib/game/shared/types/types";

const CONFIG = { buildings: {}, workers: [] } as unknown as GameConfig;

function makeState(): ServerGameData {
  return {
    gameTick: 100,
    money: 0,
    totalMoneyEarned: 0,
    researchPoints: 0,
    prestigeState: { totalPrestiges: 0, corporationPoints: 0 },
    weather: { current: "clear", intensity: 0, remaining: 50 },
    buildings: [{ id: "b1", type: "ironExtractor", level: 1, active: true, workers: [] }],
    resources: { iron: 0 },
    resourceCapacity: { iron: 1_000 },
    megaProjects: [],
    // T13: payout state is validated by runServerTicks; never due here.
    payoutConfig: {
      basePayoutInterval: 1_000_000,
      lastPayoutTick: 0,
      totalPayoutsReceived: 0,
      autoCollect: true,
    },
    pendingPayout: 0,
    payoutHistory: [],
  } as unknown as ServerGameData;
}

describe("time-audit: runServerTicks", () => {
  it("advances gameTick and applies production exactly once per tick", () => {
    const { newState } = runServerTicks(makeState(), 10, CONFIG);
    expect(newState.gameTick).toBe(110);
    expect(newState.resources.iron).toBe(10);
    expect(newState.money).toBe(20);
  });

  it("does not mutate the input state (no double-application on retry)", () => {
    const s = makeState();
    runServerTicks(s, 5, CONFIG);
    expect(s.gameTick).toBe(100);
    expect(s.resources.iron).toBe(0);
  });

  it("caps resources at capacity during long runs", () => {
    const { newState, productionSnapshot } = runServerTicks(makeState(), 1_500, CONFIG);
    expect(newState.resources.iron).toBe(1_000);
    expect(productionSnapshot.storageOverflow?.iron?.wasted).toBe(500);
  });

  // FIXED A10: `ticks` must be a non-negative safe integer (2.5 used to run
  // 3 ticks, NaN/negative silently ran 0, Infinity looped forever).
  it("A10: rejects a non-integer tick count", () => {
    expect(() => runServerTicks(makeState(), 2.5, CONFIG)).toThrow(RangeError);
  });

  it("A10: rejects NaN / negative tick counts instead of silently no-op", () => {
    expect(() => runServerTicks(makeState(), Number.NaN, CONFIG)).toThrow(RangeError);
    expect(() => runServerTicks(makeState(), -5, CONFIG)).toThrow(RangeError);
  });

  it("A10: rejects Infinity / unsafe tick counts instead of looping forever", () => {
    expect(() => runServerTicks(makeState(), Number.POSITIVE_INFINITY, CONFIG)).toThrow(RangeError);
    expect(() => runServerTicks(makeState(), Number.MAX_SAFE_INTEGER + 2, CONFIG)).toThrow(RangeError);
  });

  it("accepts 0 ticks (no-op settlement)", () => {
    const { newState } = runServerTicks(makeState(), 0, CONFIG);
    expect(newState.gameTick).toBe(100);
  });
});
