// Research queue promotion is server-owned (researchProgress.ts).
// RP is paid at enqueue (add_research_to_queue); the server tick promotes
// the queue head into `activeResearch` when nothing is active — right
// after a completion or when idle — exactly once.

import { describe, expect, it, vi } from "vitest";

const { BALANCE } = vi.hoisted(() => ({
  BALANCE: {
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
  },
}));

vi.mock("@/lib/game/config/balance/balanceConfig", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/game/config/balance/balanceConfig")>();
  return { ...actual, getBalance: () => BALANCE };
});

// researchSpeed = 1 × (1 + 1) = 2 per tick.
vi.mock("@/lib/game/production/engine/math/multipliers.server", () => ({
  buildMultipliersServer: vi.fn(() => ({ eventResearch: 1, researchBonus: 1, powerEfficiency: 1 })),
  buildWorkerDefsMap: vi.fn(() => ({})),
  getBuildingDef: vi.fn(() => null),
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
import { advanceResearchTick } from "@/lib/game/production/engine/tick/researchProgress";
import {
  validateAddResearchToQueueAction,
  validateRemoveResearchFromQueueAction,
} from "@/lib/game/production/engine/validators/research";
import type { GameConfig } from "@/lib/game/config/types/gameConfig";
import type { Quest, ServerGameData } from "@/lib/game/shared/types/types";

function node(id: string, cost: number, timeRequired: number, prerequisites: string[] = []) {
  return {
    id,
    name: id,
    description: "",
    category: "production",
    tier: 1,
    cost,
    timeRequired,
    prerequisites,
    effects: [],
    icon: "",
  };
}

// A: 4 ticks (2/tick → 8), B: 6 ticks (12), C requires B.
const RESEARCH = [
  node("A", 100, 8),
  node("B", 200, 12, ["A"]),
  node("C", 300, 4, ["B"]),
] as unknown as GameConfig["research"];

const CONFIG = { buildings: {}, workers: [], research: RESEARCH } as unknown as GameConfig;
const CACHE = { eventResearch: 1, researchBonus: 1 };

function researchQuest(): Quest {
  return {
    id: "q-research",
    name: "Researcher",
    description: "",
    type: "research",
    category: "tutorial",
    steps: [{ id: "s0", description: "Start 3 research", target: 3, current: 0, completed: false }],
    reward: { money: 10 },
    completed: false,
    claimed: false,
    icon: "",
  };
}

function makeState(overrides: Partial<ServerGameData> = {}): ServerGameData {
  return {
    gameTick: 1,
    money: 0,
    totalMoneyEarned: 0,
    researchPoints: 0,
    activeResearch: null,
    researchProgress: 0,
    completedResearch: [],
    researchQueue: [],
    stats: { researchCompleted: 0, totalResourcesProduced: {} },
    prestigeState: { totalPrestiges: 0, corporationPoints: 0 },
    weather: { current: "clear", intensity: 0, remaining: 50 },
    powerGrid: { efficiency: 1 },
    buildings: [],
    resources: {},
    resourceCapacity: {},
    megaProjects: [],
    quests: [],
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

describe("research queue promotion (server tick)", () => {
  it("promotes the head on the same tick the active research completes", () => {
    const { newState } = runServerTicks(
      makeState({ activeResearch: "A", researchQueue: ["B"] }),
      4,
      CONFIG,
    );
    expect(newState.completedResearch).toEqual(["A"]);
    expect(newState.activeResearch).toBe("B");
    expect(newState.researchProgress).toBe(0);
    expect(newState.researchQueue).toEqual([]);
    // completion refund only; promotion is free (RP paid at enqueue)
    expect(newState.researchPoints).toBe(50);
    expect(newState.stats.researchCompleted).toBe(1);
  });

  it("runs the whole queue to completion, each research exactly once", () => {
    const { newState } = runServerTicks(
      makeState({ activeResearch: "A", researchQueue: ["B", "C"] }),
      200,
      CONFIG,
    );
    expect(newState.completedResearch).toEqual(["A", "B", "C"]);
    expect(newState.activeResearch).toBeNull();
    expect(newState.researchQueue).toEqual([]);
    expect(newState.stats.researchCompleted).toBe(3);
    expect(newState.researchPoints).toBe(50 + 100 + 150);
  });

  it("promotes while idle (queued with no active research)", () => {
    const { newState } = runServerTicks(makeState({ researchQueue: ["A"] }), 1, CONFIG);
    expect(newState.activeResearch).toBe("A");
    expect(newState.researchQueue).toEqual([]);
    expect(newState.researchProgress).toBe(0);
    expect(newState.researchPoints).toBe(0);
  });

  it("drops + refunds a head that can not start, then promotes the next", () => {
    // "A" already completed (started directly while queued) → refund 100.
    // "C" needs B, which is not completed → refund 300. "B" starts.
    const { newState } = runServerTicks(
      makeState({
        completedResearch: ["A"],
        researchQueue: ["A", "C", "ghost", "B"],
        researchPoints: 5,
      }),
      1,
      CONFIG,
    );
    expect(newState.activeResearch).toBe("B");
    expect(newState.researchQueue).toEqual([]);
    expect(newState.researchPoints).toBe(5 + 100 + 300 + 0);
  });

  it("advanceResearchTick reports promoted / dropped ids and is pure", () => {
    const state = makeState({ completedResearch: ["A"], researchQueue: ["ghost", "B", "C"] });
    const before = structuredClone(state);
    const patch = advanceResearchTick(state, CACHE, RESEARCH);
    expect(patch?.promotedId).toBe("B");
    expect(patch?.droppedFromQueue).toEqual(["ghost"]);
    expect(patch?.researchQueue).toEqual(["C"]);
    expect(state).toEqual(before);
  });

  it("empty queue + nothing active → no patch (unchanged)", () => {
    expect(advanceResearchTick(makeState(), CACHE, RESEARCH)).toBeNull();
  });

  it("fails closed on a corrupt queue", () => {
    expect(() =>
      runServerTicks(makeState({ researchQueue: [42] as unknown as string[] }), 1, CONFIG),
    ).toThrow(RangeError);
  });

  it("legacy rows without researchQueue behave as an empty queue", () => {
    const state = makeState({ activeResearch: "A" });
    delete (state as Partial<ServerGameData>).researchQueue;
    const { newState } = runServerTicks(state, 10, CONFIG);
    expect(newState.completedResearch).toEqual(["A"]);
    expect(newState.activeResearch).toBeNull();
  });

  it("a promotion counts as starting research for research quests", () => {
    const { newState } = runServerTicks(
      makeState({ activeResearch: "A", researchQueue: ["B", "C"], quests: [researchQuest()] }),
      200,
      CONFIG,
    );
    // B and C were started by promotion (A was started by the action).
    expect(newState.quests[0].steps[0].current).toBe(2);
  });

  it.each([
    [40, [4, 36]],
    [40, [3, 1, 36]],
    [40, [1, 1, 1, 1, 1, 35]],
    [40, [10, 10, 10, 10]],
  ])("%i ticks in one call == split %j (exactly-once promotion)", (total, parts) => {
    const base = makeState({ activeResearch: "A", researchQueue: ["B", "C"], quests: [researchQuest()] });
    const whole = runServerTicks(base, total, CONFIG).newState;
    let split = base;
    for (const n of parts) split = runServerTicks(split, n, CONFIG).newState;
    expect(split).toEqual(whole);
    expect(whole.completedResearch).toEqual(["A", "B", "C"]);
  });

  it("queue → add/remove validators still net to 0 RP around promotion", () => {
    let state = makeState({ researchPoints: 1_000, completedResearch: ["A"] });
    const add = validateAddResearchToQueueAction("B", state, CONFIG);
    expect(add.valid).toBe(true);
    state = { ...state, ...add.correctedState } as ServerGameData;
    expect(state.researchPoints).toBe(800);
    // promoted on the next tick, no second charge
    state = runServerTicks(state, 1, CONFIG).newState;
    expect(state.activeResearch).toBe("B");
    expect(state.researchPoints).toBe(800);
    // no longer removable from the queue (it left the queue)
    expect(validateRemoveResearchFromQueueAction("B", state, CONFIG).valid).toBe(false);
  });
});
