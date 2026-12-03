// Server-authoritative quest progress.
//
// Before: quest progress was tracked only by the client store, so the
// server `claim_quest` (requires `quest.completed` on the server row)
// always failed. Now:
//   - the server tick tracks stats.totalResourcesProduced and applies the
//     periodic reach / earn / produce checks (every 10th tick)
//   - the action pipeline applies the action's quest event to the
//     correctedState it persists (build, sell, research, transport,
//     hire_worker, fulfill_contract, do_prestige)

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

vi.mock("@/lib/game/production/engine/math/multipliers.server", () => ({
  buildMultipliersServer: vi.fn(() => ({ eventResearch: 1, researchBonus: 0, powerEfficiency: 1 })),
  buildWorkerDefsMap: vi.fn(() => ({})),
  getBuildingDef: vi.fn(
    (type: string, defs: Record<string, unknown>) => defs[type] ?? null,
  ),
}));

// Each active ironMine produces 3 iron per tick; power runs at 85 %.
vi.mock("@/lib/game/production/productionCalculator", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/game/production/productionCalculator")>();
  return {
    ...actual,
    computePowerGrid: vi.fn(() => ({
      totalProduction: 10,
      totalConsumption: 10,
      efficiency: 0.85,
      overload: false,
      fuelConsumption: [],
    })),
    computeProduction: vi.fn((b: { type: string; active: boolean }) =>
      b.type === "ironMine" && b.active
        ? {
            canProduce: true,
            inputs: [],
            actualInputs: [],
            outputs: [{ resource: "iron", amount: 3 }],
            efficiency: 1,
          }
        : { canProduce: false, inputs: [], actualInputs: [], outputs: [], efficiency: 0 },
    ),
    // 5 money per tick so "earn" quests move with totalMoneyEarned.
    computeEndgameIncome: vi.fn(() => ({ moneyPerTick: 5, researchPerTick: 0, corpPerTick: 0 })),
  };
});

vi.mock("@/lib/game/production/engine/tick/weatherTick", () => ({
  advanceWeatherTick: vi.fn(),
}));

vi.mock("@/lib/game/production/engine/tick/productionSnapshot", () => ({
  buildProductionSnapshotServer: vi.fn(() => ({ storageOverflow: {} })),
}));

import { runServerTicks } from "@/lib/game/production/engine/tick/runServerTicks";
import { validateClaimQuestAction } from "@/lib/game/production/engine/validators/quests";
import {
  ACTION_QUEST_EVENTS,
  withActionQuestProgress,
} from "@/lib/game/actions/server/shared/actionQuestProgress";
import type { ActionResponse, ActionType } from "@/lib/game/actions/server/shared/actionTypes";
import type { GameConfig } from "@/lib/game/config/types/gameConfig";
import type { GameState, Quest, QuestStep, ServerGameData } from "@/lib/game/shared/types/types";

const CONFIG = {
  buildings: { ironMine: { category: "extractor", tier: 1 } },
  workers: [],
  research: [],
} as unknown as GameConfig;

function step(target: number, description = "step"): QuestStep {
  return { id: `${description}-${target}`, description, target, current: 0, completed: false };
}

function quest(id: string, type: Quest["type"], steps: QuestStep[], extra: Partial<Quest> = {}): Quest {
  return {
    id,
    name: id,
    description: "",
    type,
    category: "tutorial",
    steps,
    reward: { money: 100 },
    completed: false,
    claimed: false,
    icon: "",
    ...extra,
  };
}

function makeState(overrides: Partial<ServerGameData> = {}): ServerGameData {
  return {
    gameTick: 0,
    money: 0,
    totalMoneyEarned: 0,
    researchPoints: 0,
    activeResearch: null,
    researchProgress: 0,
    completedResearch: [],
    researchQueue: [],
    stats: { researchCompleted: 0, totalResourcesProduced: { iron: 0 } },
    prestigeState: { totalPrestiges: 0, corporationPoints: 0, megaFactoryUnlocked: false, bonuses: [] },
    weather: { current: "clear", intensity: 0, remaining: 50 },
    powerGrid: { efficiency: 1 },
    buildings: [{ id: "m1", type: "ironMine", level: 1, efficiency: 1, active: true, workers: [], placedAt: 0 }],
    resources: { iron: 0 },
    resourceCapacity: { iron: 1_000_000 },
    megaProjects: [],
    quests: [
      quest("produce-iron", "produce", [step(100), step(1_000)], { targetResource: "iron" }),
      quest("earn", "earn", [step(150)]),
      quest("reach", "reach", [step(80, "Reach 80% efficiency")]),
      quest("sell", "sell", [step(1)]),
    ],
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

const byId = (s: { quests: Quest[] }, id: string) => s.quests.find((q) => q.id === id) as Quest;

describe("server tick: quest progress", () => {
  it("tracks lifetime production in stats.totalResourcesProduced", () => {
    const { newState } = runServerTicks(makeState(), 7, CONFIG);
    expect(newState.stats.totalResourcesProduced.iron).toBe(21);
  });

  it("produce / earn / reach advance every 10th tick and complete server-side", () => {
    const { newState } = runServerTicks(makeState(), 40, CONFIG);
    const produce = byId(newState, "produce-iron");
    expect(produce.steps.map((s) => s.current)).toEqual([120, 120]);
    expect(produce.steps[0].completed).toBe(true);
    expect(produce.completed).toBe(false);
    expect(byId(newState, "earn").completed).toBe(true); // 40 × 5 = 200 ≥ 150
    const reach = byId(newState, "reach");
    expect(reach.steps[0].current).toBe(80); // round(85) capped at 80
    expect(reach.completed).toBe(true);
    expect(byId(newState, "sell").completed).toBe(false);
  });

  it("not a quest tick → quests unchanged (tick 9)", () => {
    const { newState } = runServerTicks(makeState(), 9, CONFIG);
    expect(newState.quests).toEqual(makeState().quests);
  });

  it("claim_quest succeeds once the server tick completed the quest (exactly once)", () => {
    const early = runServerTicks(makeState(), 20, CONFIG).newState; // earn: 100 < 150
    expect(validateClaimQuestAction("earn", early).valid).toBe(false);

    const state = runServerTicks(makeState(), 30, CONFIG).newState; // earn: 150
    const claim = validateClaimQuestAction("earn", state);
    expect(claim.valid).toBe(true);
    expect(claim.correctedState?.money).toBeGreaterThan(state.money);
    const claimed = { ...state, ...claim.correctedState } as ServerGameData;
    expect(validateClaimQuestAction("earn", claimed).valid).toBe(false);
    // later ticks never re-open or re-complete a claimed quest
    const later = runServerTicks(claimed, 50, CONFIG).newState;
    expect(byId(later, "earn")).toEqual(byId(claimed, "earn"));
  });

  it.each([
    [60, [30, 30]],
    [60, [9, 1, 50]],
    [60, [7, 13, 21, 19]],
    [60, [1, 59]],
  ])("%i ticks in one call == split %j", (total, parts) => {
    const base = makeState();
    const whole = runServerTicks(base, total, CONFIG).newState;
    let split = base;
    for (const n of parts) split = runServerTicks(split, n, CONFIG).newState;
    expect(split).toEqual(whole);
  });

  it("does not mutate the input state", () => {
    const base = makeState();
    const before = structuredClone(base);
    runServerTicks(base, 30, CONFIG);
    expect(base).toEqual(before);
  });
});

describe("action pipeline: quest events", () => {
  const gameState = {
    quests: [
      quest("build-any", "build", [step(1)]),
      quest("build-smelter", "build", [step(1)], { targetBuilding: "smelter" }),
      quest("sell", "sell", [step(2)]),
      quest("research", "research", [step(1)]),
      quest("transport", "transport", [step(1)]),
      quest("worker", "worker", [step(1)]),
      quest("contract", "contract", [step(1)]),
      quest("prestige", "prestige", [step(1)]),
    ],
    powerGrid: { efficiency: 1 },
    totalMoneyEarned: 0,
  } as unknown as Partial<GameState>;

  const ok = (correctedState: Partial<GameState> = { money: 1 }): ActionResponse => ({
    valid: true,
    correctedState,
  });

  it.each([
    ["build", { buildingType: "ironMine" }, ["build-any"]],
    ["build", { buildingType: "smelter" }, ["build-any", "build-smelter"]],
    ["research", { researchId: "r1" }, ["research"]],
    ["transport", {}, ["transport"]],
    ["hire_worker", {}, ["worker"]],
    ["fulfill_contract", {}, ["contract"]],
  ] as const)("%s %j completes %j", (action, payload, completedIds) => {
    const result = withActionQuestProgress(action, { ...payload }, gameState, ok());
    const done = (result.correctedState?.quests ?? [])
      .filter((q) => q.completed)
      .map((q) => q.id);
    expect(done).toEqual(completedIds);
    expect(result.correctedState?.money).toBe(1); // handler fields kept
  });

  it("sell advances by one per action (2 sells → complete)", () => {
    const first = withActionQuestProgress("sell", {}, gameState, ok());
    const second = withActionQuestProgress(
      "sell",
      {},
      { ...gameState, quests: first.correctedState?.quests },
      ok(),
    );
    expect(first.correctedState?.quests?.find((q) => q.id === "sell")?.completed).toBe(false);
    expect(second.correctedState?.quests?.find((q) => q.id === "sell")?.completed).toBe(true);
  });

  it("prestige applies the event to the post-reset quest list from correctedState", () => {
    const reset = [quest("prestige", "prestige", [step(1)]), quest("sell", "sell", [step(1)])];
    const result = withActionQuestProgress("do_prestige", {}, gameState, ok({ quests: reset }));
    expect(result.correctedState?.quests?.map((q) => q.completed)).toEqual([true, false]);
  });

  it("rejected actions never advance quests", () => {
    const rejected: ActionResponse = { valid: false, error: "nope" };
    expect(withActionQuestProgress("build", { buildingType: "x" }, gameState, rejected)).toBe(rejected);
  });

  it.each(["claim_quest", "collect_payout", "upgrade", "set_payout_auto_collect"] as ActionType[])(
    "%s has no quest event (result unchanged)",
    (action) => {
      const result = ok();
      expect(withActionQuestProgress(action, {}, gameState, result)).toBe(result);
    },
  );

  it("maps exactly the client's quest-event actions", () => {
    expect(Object.keys(ACTION_QUEST_EVENTS).sort()).toEqual(
      ["build", "do_prestige", "fulfill_contract", "hire_worker", "research", "sell", "transport"].sort(),
    );
  });

  it("an action-completed quest is claimable on the server", () => {
    const result = withActionQuestProgress("transport", {}, gameState, ok());
    const state = {
      ...gameState,
      ...result.correctedState,
      money: 0,
      totalMoneyEarned: 0,
      researchPoints: 0,
      weather: { current: "clear" },
    } as unknown as ServerGameData;
    expect(validateClaimQuestAction("transport", state).valid).toBe(true);
  });
});
