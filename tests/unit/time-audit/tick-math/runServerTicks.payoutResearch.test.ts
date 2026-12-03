// SERVER_TIME_AUDIT T13: payout accrual and research progress/completion
// are advanced by the server tick engine (previously client-driven).
//
// Power/production/endgame/weather/snapshot are stubbed so the only
// moving parts are the T13 rules. The REAL `computePayout` math runs
// against a mocked balance config, and the multiplier cache is a fixed
// fixture, so the parity tests compare the server engine against a
// verbatim transcription of the removed client tick
// (`src/lib/game/actions/gameTick.ts` @ 7aa6459c~1, L280-308 + L811-864).

import { beforeEach, describe, expect, it, vi } from "vitest";

const { BALANCE, CACHE, buildMultipliersServer, seenCompleted } = vi.hoisted(() => {
  const BALANCE = {
    payout: { extractorRate: 20, factoryRate: 50, powerRate: 10 },
    // Passive RP income is covered by runServerTicks.passiveResearch.test;
    // zero rates keep this file focused on payout + research timers.
    rp: {
      completionRefundRatio: 0.5,
      passiveBase: 0,
      aiLabBonus: 0,
      extractorRate: 0,
      powerRate: 0,
      factoryT1Rate: 0,
      factoryT2Rate: 0,
      factoryT3Rate: 0,
      factoryT4Rate: 0,
      factoryT5Rate: 0,
    },
  };
  const CACHE = {
    powerEfficiency: 1,
    productionBonus: 0.25,
    eventProductionGlobal: 1.1,
    weatherProduction: 0.95,
    eventResearch: 1.5,
    researchBonus: 0.2,
  };
  // completedResearch as seen by each cache build (copied at call time).
  const seenCompleted: string[][] = [];
  return {
    BALANCE,
    CACHE,
    seenCompleted,
    buildMultipliersServer: vi.fn((state: { completedResearch?: string[] }) => {
      seenCompleted.push([...(state.completedResearch ?? [])]);
      return { ...CACHE };
    }),
  };
});

vi.mock("@/lib/game/config/balance/balanceConfig", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/game/config/balance/balanceConfig")>();
  return { ...actual, getBalance: () => BALANCE };
});

vi.mock("@/lib/game/production/engine/math/multipliers.server", () => ({
  buildMultipliersServer,
  buildWorkerDefsMap: vi.fn(() => ({})),
  getBuildingDef: vi.fn(() => undefined),
}));

vi.mock("@/lib/game/production/productionCalculator", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/game/production/productionCalculator")>();
  return {
    ...actual,
    computePowerGrid: vi.fn(() => ({
      totalProduction: 0,
      totalConsumption: 0,
      efficiency: 1,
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
    computeEndgameIncome: vi.fn(() => ({
      moneyPerTick: 0,
      researchPerTick: 0,
      corpPerTick: 0,
    })),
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
  PAYOUT_HISTORY_LIMIT,
  advancePayoutTick,
} from "@/lib/game/production/engine/tick/payoutAccrual";
import {
  advanceResearchTick,
  computeCompletionRefund,
  computeResearchSpeed,
} from "@/lib/game/production/engine/tick/researchProgress";
import { computePayout } from "@/lib/game/production/productionCalculator";
import type { GameConfig } from "@/lib/game/config/types/gameConfig";
import type { MultiplierCache } from "@/lib/game/production/productionCalculator";
import type { PayoutRecord, ServerGameData } from "@/lib/game/shared/types/types";

// ── fixture ─────────────────────────────────────────────────────────────

const RESEARCH: GameConfig["research"] = [
  {
    id: "r1",
    name: "Research One",
    description: "",
    category: "production",
    tier: 1,
    cost: 101,
    timeRequired: 10,
    prerequisites: [],
    effects: [],
    icon: "",
  },
  {
    id: "r2",
    name: "Research Two",
    description: "",
    category: "production",
    tier: 2,
    cost: 400,
    timeRequired: 50,
    prerequisites: ["r1"],
    effects: [],
    icon: "",
  },
];

const CONFIG = {
  buildings: {
    ironExtractor: { category: "extractor" },
    ironSmelter: { category: "factory" },
    coalPlant: { category: "power" },
  },
  workers: [],
  research: RESEARCH,
} as unknown as GameConfig;

const DEFS = { buildings: CONFIG.buildings, workers: {} };

function building(id: string, type: string, level: number, efficiency: number, active = true) {
  return { id, type, level, efficiency, active, workers: [], placedAt: 0, isBuilding: false };
}

function makeState(
  overrides: Partial<{
    gameTick: number;
    autoCollect: boolean;
    basePayoutInterval: number;
    lastPayoutTick: number;
    pendingPayout: number;
    payoutHistory: PayoutRecord[];
    buildings: ReturnType<typeof building>[];
    activeResearch: string | null;
    researchProgress: number;
    completedResearch: string[];
    researchPoints: number;
  }> = {},
): ServerGameData {
  return {
    gameTick: overrides.gameTick ?? 0,
    money: 1_000,
    totalMoneyEarned: 5_000,
    researchPoints: overrides.researchPoints ?? 0,
    activeResearch: overrides.activeResearch ?? null,
    researchProgress: overrides.researchProgress ?? 0,
    completedResearch: overrides.completedResearch ?? [],
    researchQueue: [],
    stats: { researchCompleted: 0 },
    prestigeState: { totalPrestiges: 0, corporationPoints: 0 },
    weather: { current: "clear", intensity: 0, remaining: 50 },
    buildings: overrides.buildings ?? [
      building("e1", "ironExtractor", 2, 0.9),
      building("f1", "ironSmelter", 1, 1),
      building("p1", "coalPlant", 3, 0.5),
      building("e2", "ironExtractor", 5, 1, false),
    ],
    resources: {},
    resourceCapacity: {},
    megaProjects: [],
    payoutConfig: {
      basePayoutInterval: overrides.basePayoutInterval ?? 10,
      lastPayoutTick: overrides.lastPayoutTick ?? 0,
      totalPayoutsReceived: 0,
      autoCollect: overrides.autoCollect ?? false,
    },
    pendingPayout: overrides.pendingPayout ?? 0,
    payoutHistory: overrides.payoutHistory ?? [],
  } as unknown as ServerGameData;
}

// Hand-computed amount for the default fixture (real computePayout math):
// extractor 20*2*0.9=36, factory 50*1*1=50, power 10*3*0.5=15 → 101;
// avg active efficiency (0.9+1+0.5)/3=0.8 → 80.8; ×1.25 ×1.1 ×0.95 = 105.545
// → floor 105.
const PAYOUT_PER_CYCLE = 105;
// researchSpeed = eventResearch × (1 + researchBonus) = 1.5 × 1.2 = 1.8
const RESEARCH_SPEED = 1.8;

// ── verbatim client reference (removed gameTick.ts) ─────────────────────

function clientReferenceTick(state: ServerGameData): ServerGameData {
  const newTick = state.gameTick + 1;
  const cache = { ...CACHE } as unknown as MultiplierCache;
  const newStats = { ...state.stats };

  // L280-308
  let newResearchProgress = state.researchProgress;
  let newActiveResearch = state.activeResearch;
  const newCompletedResearch = [...state.completedResearch];
  let newResearchPoints = state.researchPoints;
  if (newActiveResearch) {
    const node = RESEARCH.find((r) => r.id === newActiveResearch);
    if (node) {
      const researchSpeed = cache.eventResearch * (1 + cache.researchBonus);
      newResearchProgress += researchSpeed;
      if (newResearchProgress >= node.timeRequired) {
        newCompletedResearch.push(newActiveResearch);
        newActiveResearch = null;
        newResearchProgress = 0;
        newResearchPoints += Math.floor(node.cost * BALANCE.rp.completionRefundRatio);
        newStats.researchCompleted++;
      }
    }
  }

  // L811-864
  let newPayoutConfig = { ...state.payoutConfig };
  let newPendingPayout = state.pendingPayout;
  let newPayoutHistory = state.payoutHistory;
  let payoutMoneyEarned = 0;
  const ticksSinceLastPayout = newTick - newPayoutConfig.lastPayoutTick;
  if (ticksSinceLastPayout >= newPayoutConfig.basePayoutInterval && state.buildings.length > 0) {
    const payoutAmount = computePayout(state, cache, DEFS).amountPerCycle;
    const activeBuildings = state.buildings.filter((b) => b.active);
    const avgEfficiency =
      activeBuildings.length > 0
        ? activeBuildings.reduce((sum, b) => sum + b.efficiency, 0) / activeBuildings.length
        : 0;
    if (payoutAmount > 0) {
      if (newPayoutConfig.autoCollect) payoutMoneyEarned = payoutAmount;
      else newPendingPayout += payoutAmount;
      newPayoutHistory = [
        ...state.payoutHistory.slice(-9),
        { tick: newTick, amount: payoutAmount, buildingCount: activeBuildings.length, efficiency: avgEfficiency },
      ];
      newPayoutConfig = {
        ...newPayoutConfig,
        lastPayoutTick: newTick,
        totalPayoutsReceived: newPayoutConfig.totalPayoutsReceived + 1,
      };
    }
  }

  return {
    ...state,
    gameTick: newTick,
    money: state.money + payoutMoneyEarned,
    totalMoneyEarned: state.totalMoneyEarned + payoutMoneyEarned,
    researchPoints: newResearchPoints,
    completedResearch: newCompletedResearch,
    activeResearch: newActiveResearch,
    researchProgress: newResearchProgress,
    stats: newStats,
    payoutConfig: newPayoutConfig,
    pendingPayout: newPendingPayout,
    payoutHistory: newPayoutHistory,
  };
}

function runClientReference(state: ServerGameData, ticks: number): ServerGameData {
  let s = state;
  for (let i = 0; i < ticks; i++) s = clientReferenceTick(s);
  return s;
}

function timerFields(s: ServerGameData) {
  return {
    gameTick: s.gameTick,
    money: s.money,
    totalMoneyEarned: s.totalMoneyEarned,
    researchPoints: s.researchPoints,
    completedResearch: s.completedResearch,
    activeResearch: s.activeResearch,
    researchProgress: s.researchProgress,
    researchCompleted: s.stats.researchCompleted,
    payoutConfig: s.payoutConfig,
    pendingPayout: s.pendingPayout,
    payoutHistory: s.payoutHistory,
  };
}

beforeEach(() => {
  buildMultipliersServer.mockClear();
  seenCompleted.length = 0;
});

// ── payout ──────────────────────────────────────────────────────────────

describe("T13 payout accrual (server tick)", () => {
  it("fixture sanity: real computePayout yields the hand-computed cycle amount", () => {
    const cache = { ...CACHE } as unknown as MultiplierCache;
    expect(computePayout(makeState(), cache, DEFS).amountPerCycle).toBe(PAYOUT_PER_CYCLE);
  });

  it("accrues pendingPayout once per interval when autoCollect is off", () => {
    const { newState } = runServerTicks(makeState(), 35, CONFIG);
    expect(newState.pendingPayout).toBe(3 * PAYOUT_PER_CYCLE);
    expect(newState.payoutConfig.lastPayoutTick).toBe(30);
    expect(newState.payoutConfig.totalPayoutsReceived).toBe(3);
    expect(newState.payoutHistory.map((r) => r.tick)).toEqual([10, 20, 30]);
    expect(newState.payoutHistory[0]).toEqual({
      tick: 10,
      amount: PAYOUT_PER_CYCLE,
      buildingCount: 3,
      efficiency: (0.9 + 1 + 0.5) / 3,
    });
    // Not credited until collect_payout.
    expect(newState.money).toBe(1_000);
    expect(newState.totalMoneyEarned).toBe(5_000);
  });

  it("does not pay before the interval elapses (tick 9 of 10)", () => {
    const { newState } = runServerTicks(makeState(), 9, CONFIG);
    expect(newState.pendingPayout).toBe(0);
    expect(newState.payoutHistory).toEqual([]);
    expect(newState.payoutConfig.lastPayoutTick).toBe(0);
  });

  it("autoCollect credits money + totalMoneyEarned and leaves pendingPayout untouched", () => {
    const { newState } = runServerTicks(makeState({ autoCollect: true, pendingPayout: 7 }), 20, CONFIG);
    expect(newState.money).toBe(1_000 + 2 * PAYOUT_PER_CYCLE);
    expect(newState.totalMoneyEarned).toBe(5_000 + 2 * PAYOUT_PER_CYCLE);
    expect(newState.pendingPayout).toBe(7);
    expect(newState.payoutConfig.totalPayoutsReceived).toBe(2);
  });

  it("cap: at most one payout per tick even when far behind the interval", () => {
    const { newState } = runServerTicks(
      makeState({ gameTick: 1_000, lastPayoutTick: 0 }),
      1,
      CONFIG,
    );
    expect(newState.pendingPayout).toBe(PAYOUT_PER_CYCLE);
    expect(newState.payoutConfig.totalPayoutsReceived).toBe(1);
    expect(newState.payoutConfig.lastPayoutTick).toBe(1_001);
  });

  it(`cap: payoutHistory keeps only the last ${PAYOUT_HISTORY_LIMIT} records`, () => {
    const { newState } = runServerTicks(makeState(), 150, CONFIG);
    expect(newState.payoutConfig.totalPayoutsReceived).toBe(15);
    expect(newState.pendingPayout).toBe(15 * PAYOUT_PER_CYCLE);
    expect(newState.payoutHistory).toHaveLength(PAYOUT_HISTORY_LIMIT);
    expect(newState.payoutHistory[0].tick).toBe(60);
    expect(newState.payoutHistory[PAYOUT_HISTORY_LIMIT - 1].tick).toBe(150);
  });

  it("zero-amount cycle changes nothing and keeps the gate open (client rule)", () => {
    const state = makeState({ buildings: [building("e2", "ironExtractor", 5, 1, false)] });
    const { newState } = runServerTicks(state, 25, CONFIG);
    expect(newState.pendingPayout).toBe(0);
    expect(newState.payoutConfig.lastPayoutTick).toBe(0);
    expect(newState.payoutConfig.totalPayoutsReceived).toBe(0);
    expect(newState.payoutHistory).toEqual([]);
  });

  it("no buildings → no payout", () => {
    const { newState } = runServerTicks(makeState({ buildings: [] }), 25, CONFIG);
    expect(newState.pendingPayout).toBe(0);
    expect(newState.payoutConfig.totalPayoutsReceived).toBe(0);
  });

  it("collect_payout can still collect the server-accrued pendingPayout", async () => {
    const { validateCollectPayoutAction } = await import(
      "@/lib/game/production/engine/validators/quests"
    );
    const { newState } = runServerTicks(makeState(), 20, CONFIG);
    const result = validateCollectPayoutAction(newState);
    expect(result.valid).toBe(true);
    expect(result.correctedState).toEqual({
      money: 1_000 + 2 * PAYOUT_PER_CYCLE,
      totalMoneyEarned: 5_000 + 2 * PAYOUT_PER_CYCLE,
      pendingPayout: 0,
    });
  });

  it.each([
    ["basePayoutInterval NaN", { basePayoutInterval: Number.NaN }],
    ["basePayoutInterval 0", { basePayoutInterval: 0 }],
    ["lastPayoutTick Infinity", { lastPayoutTick: Number.POSITIVE_INFINITY }],
    ["pendingPayout Infinity", { pendingPayout: Number.POSITIVE_INFINITY }],
    ["pendingPayout negative", { pendingPayout: -1 }],
  ])("fails closed on invalid payout state: %s", (_label, overrides) => {
    expect(() => runServerTicks(makeState(overrides), 1, CONFIG)).toThrow(RangeError);
  });

  it("fails closed when payoutConfig is missing", () => {
    const state = makeState();
    delete (state as Partial<ServerGameData>).payoutConfig;
    expect(() => runServerTicks(state, 1, CONFIG)).toThrow(/payoutConfig missing/);
  });

  it("advancePayoutTick is pure (does not mutate its input)", () => {
    const state = makeState({ gameTick: 10 });
    const before = structuredClone(state);
    const patch = advancePayoutTick(state, { ...CACHE } as unknown as MultiplierCache, DEFS);
    expect(patch?.pendingPayout).toBe(PAYOUT_PER_CYCLE);
    expect(state).toEqual(before);
  });
});

// ── research ────────────────────────────────────────────────────────────

describe("T13 research progress / completion (server tick)", () => {
  it("speed matches the client formula eventResearch × (1 + researchBonus)", () => {
    expect(computeResearchSpeed(CACHE)).toBeCloseTo(RESEARCH_SPEED, 12);
    expect(computeCompletionRefund(101, 0.5)).toBe(50);
  });

  it("advances researchProgress by the speed each tick until completion", () => {
    const { newState } = runServerTicks(makeState({ activeResearch: "r1" }), 5, CONFIG);
    expect(newState.activeResearch).toBe("r1");
    expect(newState.researchProgress).toBeCloseTo(5 * RESEARCH_SPEED, 9);
    expect(newState.completedResearch).toEqual([]);
    expect(newState.researchPoints).toBe(0);
  });

  it("completes on the tick progress reaches timeRequired and applies effects once", () => {
    // 10 / 1.8 → tick 6 (10.8 >= 10).
    const { newState } = runServerTicks(
      makeState({ activeResearch: "r1", researchPoints: 3 }),
      6,
      CONFIG,
    );
    expect(newState.activeResearch).toBeNull();
    expect(newState.researchProgress).toBe(0);
    expect(newState.completedResearch).toEqual(["r1"]);
    expect(newState.researchPoints).toBe(3 + Math.floor(101 * 0.5));
    expect(newState.stats.researchCompleted).toBe(1);
  });

  it("completion is applied exactly once over a long run (N = 100)", () => {
    const { newState } = runServerTicks(makeState({ activeResearch: "r1" }), 100, CONFIG);
    expect(newState.completedResearch).toEqual(["r1"]);
    expect(newState.researchPoints).toBe(50);
    expect(newState.stats.researchCompleted).toBe(1);
    expect(newState.activeResearch).toBeNull();
  });

  it("completed research feeds the next tick's multiplier cache (unlocks)", () => {
    runServerTicks(makeState({ activeResearch: "r1" }), 7, CONFIG);
    // Ticks 1..6 build the cache from the pre-completion state (completion
    // happens inside tick 6); tick 7 sees r1 and so its effects.
    expect(seenCompleted).toHaveLength(7);
    for (let i = 0; i < 6; i++) expect(seenCompleted[i]).toEqual([]);
    expect(seenCompleted[6]).toEqual(["r1"]);
  });

  it("unknown active research id is left untouched (client rule)", () => {
    const { newState } = runServerTicks(
      makeState({ activeResearch: "ghost", researchProgress: 4 }),
      50,
      CONFIG,
    );
    expect(newState.activeResearch).toBe("ghost");
    expect(newState.researchProgress).toBe(4);
    expect(newState.completedResearch).toEqual([]);
  });

  it("guard: an active id already in completedResearch is cleared without a second refund", () => {
    const { newState } = runServerTicks(
      makeState({ activeResearch: "r1", completedResearch: ["r1"], researchPoints: 9 }),
      3,
      CONFIG,
    );
    expect(newState.activeResearch).toBeNull();
    expect(newState.researchProgress).toBe(0);
    expect(newState.completedResearch).toEqual(["r1"]);
    expect(newState.researchPoints).toBe(9);
    expect(newState.stats.researchCompleted).toBe(0);
  });

  it.each([
    ["researchProgress NaN", { researchProgress: Number.NaN }],
    ["researchProgress negative", { researchProgress: -1 }],
    ["researchPoints Infinity", { researchPoints: Number.POSITIVE_INFINITY }],
  ])("fails closed on invalid research state: %s", (_label, overrides) => {
    expect(() =>
      runServerTicks(makeState({ activeResearch: "r1", ...overrides }), 1, CONFIG),
    ).toThrow(RangeError);
  });

  it("fails closed on a non-finite research speed", () => {
    expect(() =>
      advanceResearchTick(
        makeState({ activeResearch: "r1" }),
        { eventResearch: Number.POSITIVE_INFINITY, researchBonus: 0 },
        RESEARCH,
      ),
    ).toThrow(RangeError);
  });
});

// ── parity + split settlement ───────────────────────────────────────────

describe("T13 parity with the client formula and split settlements", () => {
  it.each([
    ["pending payouts + research", { activeResearch: "r1" }, 137],
    ["autoCollect + long research", { activeResearch: "r2", completedResearch: ["r1"], autoCollect: true }, 213],
    ["mid-progress start, late gate", { activeResearch: "r1", researchProgress: 8.5, gameTick: 4, lastPayoutTick: 0 }, 57],
  ] as const)("server == client reference for %s", (_label, overrides, ticks) => {
    const base = makeState(overrides as Parameters<typeof makeState>[0]);
    const server = runServerTicks(base, ticks, CONFIG).newState;
    const client = runClientReference(base, ticks);
    expect(timerFields(server)).toEqual(timerFields(client));
  });

  it.each([
    [100, [40, 60]],
    [100, [1, 99]],
    [100, [33, 33, 34]],
    [6, [5, 1]],
    [6, [3, 3]],
  ])("%i ticks in one call == split %j (exactly-once completion)", (total, parts) => {
    const base = makeState({ activeResearch: "r1", researchPoints: 2 });
    const whole = runServerTicks(base, total, CONFIG).newState;
    let split = base;
    for (const n of parts) split = runServerTicks(split, n, CONFIG).newState;
    expect(split).toEqual(whole);
    expect(whole.completedResearch).toEqual(["r1"]);
    expect(whole.stats.researchCompleted).toBe(1);
    expect(whole.researchPoints).toBe(2 + 50);
  });

  it("does not mutate the input state across settlements", () => {
    const base = makeState({ activeResearch: "r1" });
    const before = structuredClone(base);
    runServerTicks(base, 40, CONFIG);
    expect(base).toEqual(before);
  });
});
