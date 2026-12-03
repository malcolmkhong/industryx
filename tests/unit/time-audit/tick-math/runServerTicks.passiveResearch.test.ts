// Passive RP income is server-owned (port of the removed client tick,
// `src/lib/game/actions/gameTick.ts` @ 7aa6459c~1, L317-353).
//
// The parity tests compare the server engine against a verbatim
// transcription of that client block. Power/production/payout/endgame/
// weather/snapshot are stubbed so passive RP is the only moving part.

import { beforeEach, describe, expect, it, vi } from "vitest";

const { BALANCE, power } = vi.hoisted(() => ({
  BALANCE: {
    rp: {
      completionRefundRatio: 0.5,
      passiveBase: 0.1,
      aiLabBonus: 0.5,
      extractorRate: 0.01,
      powerRate: 0.005,
      factoryT1Rate: 0.02,
      factoryT2Rate: 0.04,
      factoryT3Rate: 0.08,
      factoryT4Rate: 0.16,
      factoryT5Rate: 0.32,
    },
  },
  power: { efficiency: 0.75 },
}));

vi.mock("@/lib/game/config/balance/balanceConfig", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/game/config/balance/balanceConfig")>();
  return { ...actual, getBalance: () => BALANCE };
});

vi.mock("@/lib/game/production/engine/math/multipliers.server", () => ({
  buildMultipliersServer: vi.fn(() => ({ eventResearch: 1, researchBonus: 0, powerEfficiency: 1 })),
  buildWorkerDefsMap: vi.fn(() => ({})),
  getBuildingDef: vi.fn(
    (type: string, defs: Record<string, unknown>) => defs[type] ?? null,
  ),
}));

vi.mock("@/lib/game/production/productionCalculator", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/game/production/productionCalculator")>();
  return {
    ...actual,
    computePowerGrid: vi.fn(() => ({
      totalProduction: 0,
      totalConsumption: 0,
      efficiency: power.efficiency,
      overload: false,
      fuelConsumption: [],
    })),
    computeProduction: vi.fn(() => ({
      canProduce: false,
      inputs: [],
      actualInputs: [],
      outputs: [],
      efficiency: 0,
    })),
    computeEndgameIncome: vi.fn(() => ({ moneyPerTick: 0, researchPerTick: 0, corpPerTick: 0 })),
  };
});

vi.mock("@/lib/game/production/engine/tick/weatherTick", () => ({
  advanceWeatherTick: vi.fn(),
}));

vi.mock("@/lib/game/production/engine/tick/productionSnapshot", () => ({
  buildProductionSnapshotServer: vi.fn(() => ({ storageOverflow: {} })),
}));

import { runServerTicks } from "@/lib/game/production/engine/tick/runServerTicks";
import {
  addPassiveResearchIncome,
  computePassiveResearchIncome,
} from "@/lib/game/production/engine/tick/passiveResearchIncome";
import type { GameConfig } from "@/lib/game/config/types/gameConfig";
import type {
  BuildingDefinition,
  BuildingInstance,
  ServerGameData,
} from "@/lib/game/shared/types/types";

const BUILDING_DEFS = {
  ironExtractor: { category: "extractor", tier: 1 },
  coalPlant: { category: "power", tier: 1 },
  smelter: { category: "factory", tier: 1 },
  assembler: { category: "factory", tier: 3 },
  megaPlant: { category: "factory", tier: 5 },
  warehouse: { category: "storage", tier: 1 },
  aiLab: { category: "factory", tier: 2 },
} as unknown as Record<string, BuildingDefinition>;

const CONFIG = {
  buildings: BUILDING_DEFS,
  workers: [],
  research: [],
} as unknown as GameConfig;

function b(id: string, type: string, level: number, efficiency: number, active = true): BuildingInstance {
  return { id, type, level, efficiency, active, workers: [], placedAt: 0 } as unknown as BuildingInstance;
}

const BUILDINGS: BuildingInstance[] = [
  b("e1", "ironExtractor", 3, 0.9),
  b("p1", "coalPlant", 2, 1),
  b("f1", "smelter", 1, 0.5),
  b("f3", "assembler", 4, 0.8),
  b("f5", "megaPlant", 2, 1),
  b("s1", "warehouse", 5, 1),
  b("a1", "aiLab", 1, 1),
  b("a2", "aiLab", 2, 0.7),
  b("a3", "aiLab", 9, 1, false), // inactive: no passive bonus, no rate
  b("x1", "unknownBuilding", 7, 1), // no definition → ignored
  b("e2", "ironExtractor", 10, 1, false),
];

// ── verbatim client reference (removed gameTick.ts L317-353) ───────────

function clientPassiveRp(
  state: { buildings: BuildingInstance[]; researchPoints: number },
  effectivePowerEfficiency: number,
): number {
  const BUILDING_DEFS_C = BUILDING_DEFS;
  const bal = BALANCE;
  const droneRpEarned = 0; // always 0 at this point in the client tick
  let newResearchPoints = state.researchPoints;
  const passiveRpIncome =
    bal.rp.passiveBase *
    (1 +
      state.buildings.filter((bb) => bb.type === "aiLab" && bb.active).length *
        bal.rp.aiLabBonus);
  newResearchPoints += passiveRpIncome;
  newResearchPoints += droneRpEarned;
  const rpBuildingRates: Record<string, number> = {
    extractor: bal.rp.extractorRate,
    power: bal.rp.powerRate,
    "factory-t1": bal.rp.factoryT1Rate,
    "factory-t2": bal.rp.factoryT2Rate,
    "factory-t3": bal.rp.factoryT3Rate,
    "factory-t4": bal.rp.factoryT4Rate,
    "factory-t5": bal.rp.factoryT5Rate,
  };
  state.buildings.forEach((bb) => {
    if (!bb.active) return;
    const def = BUILDING_DEFS_C[bb.type];
    if (!def) return;
    const tierKey = def.category === "factory" ? `factory-t${def.tier}` : def.category;
    const rpRate = rpBuildingRates[tierKey];
    if (rpRate) {
      newResearchPoints += rpRate * bb.level * bb.efficiency * effectivePowerEfficiency;
    }
  });
  return newResearchPoints;
}

function makeState(overrides: Partial<ServerGameData> = {}): ServerGameData {
  return {
    gameTick: 0,
    money: 0,
    totalMoneyEarned: 0,
    researchPoints: 12.5,
    activeResearch: null,
    researchProgress: 0,
    completedResearch: [],
    researchQueue: [],
    stats: { researchCompleted: 0, totalResourcesProduced: {} },
    prestigeState: { totalPrestiges: 0, corporationPoints: 0 },
    weather: { current: "clear", intensity: 0, remaining: 50 },
    powerGrid: { efficiency: 1 },
    buildings: BUILDINGS,
    resources: {},
    resourceCapacity: {},
    megaProjects: [],
    payoutConfig: {
      basePayoutInterval: 1_000_000,
      lastPayoutTick: 0,
      totalPayoutsReceived: 0,
      autoCollect: false,
    },
    pendingPayout: 0,
    payoutHistory: [],
    ...overrides,
  } as unknown as ServerGameData;
}

beforeEach(() => {
  power.efficiency = 0.75;
});

describe("passive RP income — pure function parity", () => {
  it.each([1, 0.75, 0.33, 0])("matches the client formula bit-for-bit (power %s)", (eff) => {
    const state = { buildings: BUILDINGS, researchPoints: 12.5 };
    expect(addPassiveResearchIncome(12.5, BUILDINGS, eff, BUILDING_DEFS, BALANCE.rp)).toBe(
      clientPassiveRp(state, eff),
    );
  });

  it("breakdown: base × (1 + activeAiLabs × bonus) + per-building rates", () => {
    const r = computePassiveResearchIncome(BUILDINGS, 1, BUILDING_DEFS, BALANCE.rp);
    // 2 active AI labs: 0.1 × (1 + 2 × 0.5) = 0.2
    expect(r.passive).toBeCloseTo(0.2, 12);
    // extractor 0.01×3×0.9 + power 0.005×2×1 + t1 0.02×1×0.5 + t3 0.08×4×0.8
    // + t5 0.32×2×1 + aiLab(t2) 0.04×1×1 + 0.04×2×0.7 (storage/unknown/inactive: 0)
    const expected = 0.027 + 0.01 + 0.01 + 0.256 + 0.64 + 0.04 + 0.056;
    expect(r.building).toBeCloseTo(expected, 12);
    expect(r.total).toBeCloseTo(0.2 + expected, 12);
  });

  it("no buildings → only the passive base", () => {
    expect(computePassiveResearchIncome([], 1, BUILDING_DEFS, BALANCE.rp)).toEqual({
      passive: 0.1,
      building: 0,
      total: 0.1,
    });
  });

  it.each([
    ["passiveBase NaN", { passiveBase: Number.NaN }],
    ["aiLabBonus negative", { aiLabBonus: -1 }],
    ["factoryT3Rate Infinity", { factoryT3Rate: Number.POSITIVE_INFINITY }],
    ["extractorRate missing", { extractorRate: undefined }],
  ])("fails closed on invalid balance: %s", (_label, override) => {
    const rp = { ...BALANCE.rp, ...override } as typeof BALANCE.rp;
    expect(() => computePassiveResearchIncome(BUILDINGS, 1, BUILDING_DEFS, rp)).toThrow(RangeError);
  });

  it("fails closed on non-finite power efficiency / research points", () => {
    expect(() =>
      addPassiveResearchIncome(0, BUILDINGS, Number.NaN, BUILDING_DEFS, BALANCE.rp),
    ).toThrow(RangeError);
    expect(() =>
      addPassiveResearchIncome(Number.POSITIVE_INFINITY, BUILDINGS, 1, BUILDING_DEFS, BALANCE.rp),
    ).toThrow(RangeError);
  });
});

describe("passive RP income — server tick", () => {
  it("runServerTicks credits the client amount every tick (N = 37)", () => {
    const base = makeState();
    const { newState } = runServerTicks(base, 37, CONFIG);
    let expected = { buildings: BUILDINGS, researchPoints: 12.5 };
    for (let i = 0; i < 37; i++) {
      expected = { ...expected, researchPoints: clientPassiveRp(expected, 0.75) };
    }
    expect(newState.researchPoints).toBe(expected.researchPoints);
  });

  it("uses this tick's power efficiency", () => {
    power.efficiency = 0.2;
    const { newState } = runServerTicks(makeState(), 1, CONFIG);
    expect(newState.researchPoints).toBe(
      clientPassiveRp({ buildings: BUILDINGS, researchPoints: 12.5 }, 0.2),
    );
  });

  it.each([
    [50, [20, 30]],
    [50, [1, 49]],
    [50, [10, 10, 10, 10, 10]],
  ])("%i ticks in one call == split %j", (total, parts) => {
    const base = makeState();
    const whole = runServerTicks(base, total, CONFIG).newState;
    let split = base;
    for (const n of parts) split = runServerTicks(split, n, CONFIG).newState;
    expect(split).toEqual(whole);
  });

  it("zero ticks → no income", () => {
    expect(runServerTicks(makeState(), 0, CONFIG).newState.researchPoints).toBe(12.5);
  });
});
