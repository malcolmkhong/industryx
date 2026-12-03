// Quest progress rules moved server-side (progression/quests/questProgressRules).
// Parity: the pure rules are compared against verbatim transcriptions of
// the client code they replace:
//   - `updateQuestProgress` (store-actions/quests/questsActions.ts @ HEAD
//     before this change)
//   - the periodic quest block of the removed client tick
//     (`src/lib/game/actions/gameTick.ts` @ 7aa6459c~1, L1113-1138)

import { describe, expect, it } from "vitest";
import {
  applyQuestProgress,
  applyTickQuestProgress,
} from "@/lib/game/progression/quests/questProgressRules";
import type { Quest, QuestStep } from "@/lib/game/shared/types/types";

// ── verbatim client reference ──────────────────────────────────────────

interface RefState {
  quests: Quest[];
  powerGrid: { efficiency: number };
  totalMoneyEarned: number;
}

function clientUpdateQuestProgress(
  state: RefState,
  type: string,
  amount: number,
  targetId?: string,
): Quest[] {
  if (type === "reach") {
    const efficiency = state.powerGrid.efficiency * 100;
    return state.quests.map((q: Quest) => {
      if (q.claimed || q.completed || q.type !== "reach") return q;
      const newSteps = q.steps.map((s: QuestStep) => {
        if (s.completed) return s;
        if (s.description.toLowerCase().includes("efficiency")) {
          const newCurrent = Math.min(Math.round(efficiency), s.target);
          return { ...s, current: newCurrent, completed: newCurrent >= s.target };
        }
        const newCurrent = Math.min(amount, s.target);
        return { ...s, current: newCurrent, completed: newCurrent >= s.target };
      });
      const allStepsComplete = newSteps.every((s) => s.completed);
      return { ...q, steps: newSteps, completed: allStepsComplete };
    });
  }
  if (type === "earn") {
    return state.quests.map((q: Quest) => {
      if (q.claimed || q.completed || q.type !== "earn") return q;
      const newSteps = q.steps.map((s: QuestStep) => {
        if (s.completed) return s;
        const newCurrent = Math.min(state.totalMoneyEarned, s.target);
        return { ...s, current: newCurrent, completed: newCurrent >= s.target };
      });
      const allStepsComplete = newSteps.every((s) => s.completed);
      return { ...q, steps: newSteps, completed: allStepsComplete };
    });
  }
  if (type === "produce" && targetId) {
    return state.quests.map((q: Quest) => {
      if (q.claimed || q.completed || q.type !== "produce") return q;
      if (q.targetResource && q.targetResource !== targetId) return q;
      const newSteps = q.steps.map((s: QuestStep) => {
        if (s.completed) return s;
        const newCurrent = s.current + amount;
        return { ...s, current: newCurrent, completed: newCurrent >= s.target };
      });
      return { ...q, steps: newSteps, completed: newSteps.every((s) => s.completed) };
    });
  }
  if (type === "build" && targetId) {
    return state.quests.map((q: Quest) => {
      if (q.claimed || q.completed || q.type !== "build") return q;
      if (q.targetBuilding && q.targetBuilding !== targetId) return q;
      const newSteps = q.steps.map((s: QuestStep) => {
        if (s.completed) return s;
        const newCurrent = s.current + amount;
        return { ...s, current: newCurrent, completed: newCurrent >= s.target };
      });
      return { ...q, steps: newSteps, completed: newSteps.every((s) => s.completed) };
    });
  }
  return state.quests.map((q: Quest) => {
    if (q.claimed || q.completed) return q;
    if (q.type !== type) return q;
    const newSteps = q.steps.map((s: QuestStep) => {
      if (s.completed) return s;
      const newCurrent = s.current + amount;
      return { ...s, current: newCurrent, completed: newCurrent >= s.target };
    });
    return { ...q, steps: newSteps, completed: newSteps.every((s) => s.completed) };
  });
}

/** Client tick block L1113-1138 (one produce quest per resource). */
function clientTickQuests(
  state: RefState & { totalResourcesProduced: Record<string, number> },
  newTick: number,
): Quest[] {
  const s: RefState = { ...state };
  if (newTick % 10 === 0) {
    s.quests = clientUpdateQuestProgress(s, "reach", 0);
    s.quests = clientUpdateQuestProgress(s, "earn", 0);
    const quests = s.quests;
    quests.forEach((q) => {
      if (q.type === "produce" && !q.claimed && !q.completed && q.targetResource) {
        const totalProduced = state.totalResourcesProduced[q.targetResource] ?? 0;
        const maxStepCurrent = Math.max(...q.steps.map((st) => st.current));
        if (totalProduced > maxStepCurrent) {
          s.quests = clientUpdateQuestProgress(
            s,
            "produce",
            totalProduced - maxStepCurrent,
            q.targetResource,
          );
        }
      }
    });
  }
  return s.quests;
}

// ── fixtures ───────────────────────────────────────────────────────────

function step(description: string, target: number, current = 0, completed = false): QuestStep {
  return { id: `${description}-${target}`, description, target, current, completed };
}

function quest(
  id: string,
  type: Quest["type"],
  steps: QuestStep[],
  extra: Partial<Quest> = {},
): Quest {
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

const QUESTS: Quest[] = [
  quest("build-any", "build", [step("Build 2", 2)]),
  quest("build-mine", "build", [step("Build mines", 3, 1)], { targetBuilding: "ironMine" }),
  quest("build-smelter", "build", [step("Build smelter", 1)], { targetBuilding: "smelter" }),
  quest("sell", "sell", [step("Sell 1", 1), step("Sell 3", 3)]),
  quest("research", "research", [step("Research 2", 2)]),
  quest("contract", "contract", [step("Contract 1", 1)]),
  quest("transport", "transport", [step("Line 1", 1)]),
  quest("worker", "worker", [step("Hire 2", 2)]),
  quest("prestige", "prestige", [step("Prestige 1", 1)]),
  quest("earn", "earn", [step("Earn 1k", 1_000), step("Earn 10k", 10_000)]),
  quest("reach", "reach", [step("Reach 80% efficiency", 80), step("Reach rank", 5)]),
  quest("produce-iron", "produce", [step("Iron 100", 100), step("Iron 500", 500)], {
    targetResource: "iron",
  }),
  quest("produce-copper", "produce", [step("Copper 50", 50)], { targetResource: "copper" }),
  quest("done", "sell", [step("Sell 1", 1, 1, true)], { completed: true }),
  quest("claimed", "build", [step("Build 1", 1, 1, true)], { completed: true, claimed: true }),
];

const CTX = { powerEfficiency: 0.834, totalMoneyEarned: 2_500 };
const REF: RefState = { quests: QUESTS, powerGrid: { efficiency: 0.834 }, totalMoneyEarned: 2_500 };

// ── tests ──────────────────────────────────────────────────────────────

describe("applyQuestProgress — parity with the client updateQuestProgress", () => {
  it.each([
    ["build", 1, "ironMine"],
    ["build", 1, "smelter"],
    ["build", 1, undefined],
    ["sell", 1, undefined],
    ["research", 1, undefined],
    ["contract", 1, undefined],
    ["transport", 1, undefined],
    ["worker", 1, undefined],
    ["prestige", 1, undefined],
    ["megaProject", 1, undefined],
    ["earn", 0, undefined],
    ["reach", 0, undefined],
    ["produce", 42, "iron"],
    ["produce", 600, "iron"],
    ["produce", 5, undefined],
  ] as const)("%s ×%s target=%s", (type, amount, target) => {
    expect(applyQuestProgress(QUESTS, type, amount, target, CTX)).toEqual(
      clientUpdateQuestProgress(REF, type, amount, target),
    );
  });

  it("completes a quest once every step reaches its target (claimable)", () => {
    let quests = applyQuestProgress(QUESTS, "sell", 1, undefined, CTX);
    expect(quests.find((q) => q.id === "sell")?.completed).toBe(false);
    quests = applyQuestProgress(quests, "sell", 2, undefined, CTX);
    const sell = quests.find((q) => q.id === "sell");
    expect(sell?.completed).toBe(true);
    expect(sell?.steps.map((s) => s.current)).toEqual([1, 3]);
  });

  it("never touches claimed / completed quests and does not mutate input", () => {
    const before = structuredClone(QUESTS);
    const next = applyQuestProgress(QUESTS, "build", 5, "ironMine", CTX);
    expect(QUESTS).toEqual(before);
    expect(next.find((q) => q.id === "claimed")).toBe(QUESTS.find((q) => q.id === "claimed"));
    expect(next.find((q) => q.id === "done")).toBe(QUESTS.find((q) => q.id === "done"));
  });

  it("non-finite amounts never advance (fail closed)", () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY]) {
      const next = applyQuestProgress(QUESTS, "sell", bad, undefined, CTX);
      expect(next.find((q) => q.id === "sell")?.steps.map((s) => s.current)).toEqual([0, 0]);
      expect(next.find((q) => q.id === "sell")?.completed).toBe(false);
    }
    const earn = applyQuestProgress(QUESTS, "earn", 0, undefined, {
      powerEfficiency: Number.NaN,
      totalMoneyEarned: Number.POSITIVE_INFINITY,
    });
    expect(earn.find((q) => q.id === "earn")?.completed).toBe(false);
  });
});

describe("applyTickQuestProgress — parity with the client tick", () => {
  const produced = { iron: 137.5, copper: 12 };

  it.each([10, 20, 1_000])("tick %i runs reach + earn + produce like the client", (tick) => {
    expect(
      applyTickQuestProgress(QUESTS, tick, { ...CTX, totalResourcesProduced: produced }),
    ).toEqual(clientTickQuests({ ...REF, totalResourcesProduced: produced }, tick));
  });

  it.each([1, 9, 11, 15])("tick %i is not a quest tick (unchanged)", (tick) => {
    const next = applyTickQuestProgress(QUESTS, tick, { ...CTX, totalResourcesProduced: produced });
    expect(next).toBe(QUESTS);
  });

  it("produce steps track the lifetime total across repeated checks", () => {
    let quests = applyTickQuestProgress(QUESTS, 10, { ...CTX, totalResourcesProduced: { iron: 60 } });
    quests = applyTickQuestProgress(quests, 20, { ...CTX, totalResourcesProduced: { iron: 130 } });
    const iron = quests.find((q) => q.id === "produce-iron");
    expect(iron?.steps.map((s) => s.current)).toEqual([130, 130]);
    expect(iron?.steps.map((s) => s.completed)).toEqual([true, false]);
  });

  it("bug fix: two open produce quests on one resource are not double counted", () => {
    const two = [
      quest("iron-a", "produce", [step("Iron 1000", 1_000)], { targetResource: "iron" }),
      quest("iron-b", "produce", [step("Iron 2000", 2_000)], { targetResource: "iron" }),
    ];
    const next = applyTickQuestProgress(two, 10, { ...CTX, totalResourcesProduced: { iron: 300 } });
    expect(next.map((q) => q.steps[0].current)).toEqual([300, 300]);
  });

  it("produce quest without steps is skipped (client: Math.max() = -Infinity)", () => {
    const empty = [quest("iron-empty", "produce", [], { targetResource: "iron" })];
    expect(() =>
      applyTickQuestProgress(empty, 10, { ...CTX, totalResourcesProduced: { iron: 5 } }),
    ).not.toThrow();
  });
});
