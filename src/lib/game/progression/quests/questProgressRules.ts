// ============================================
// questProgressRules — pure quest progress rules (client + server).
// ============================================
//
// Single owner of the quest progress rules. Before the server-authoritative
// move these lived only in the client store action `updateQuestProgress`
// (`src/lib/game/state/store-actions/quests/questsActions.ts`) and the
// removed client tick (`src/lib/game/actions/gameTick.ts` @ 7aa6459c~1,
// L1113-1138). The server now owns quest progress (claim_quest requires
// `quest.completed` on the server row), so both the server tick and the
// server action pipeline call these functions; the client action delegates
// here so a local prediction can never disagree with the server rules.
//
// Rules (verbatim from the client):
//   - claimed or completed quests never change
//   - a completed step never changes
//   - "reach": steps whose description mentions "efficiency" become
//       min(round(powerEfficiency × 100), target); every other reach step
//       becomes min(amount, target)  (the client always passed amount 0)
//   - "earn": steps become min(totalMoneyEarned, target)
//   - "produce" / "build" with a target: only quests whose
//       targetResource / targetBuilding is unset or equal to the target;
//       incomplete steps += amount
//   - any other type (and produce/build without a target): quests of that
//       type, incomplete steps += amount
//   - step.completed = current >= target; quest.completed = every step done
//
// Pure: inputs are never mutated; unchanged quests keep their identity.
// This module is client-safe (no server imports).

import type { Quest, QuestStep } from "../../shared/types/quests";

export interface QuestProgressContext {
  /** Power-grid efficiency as a 0..1 ratio (state.powerGrid.efficiency). */
  powerEfficiency: number;
  totalMoneyEarned: number;
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function finishQuest(q: Quest, steps: QuestStep[]): Quest {
  return { ...q, steps, completed: steps.every((s) => s.completed) };
}

function addToSteps(q: Quest, amount: number): Quest {
  const steps = q.steps.map((s) => {
    if (s.completed) return s;
    const current = s.current + amount;
    return { ...s, current, completed: current >= s.target };
  });
  return finishQuest(q, steps);
}

function isOpen(q: Quest): boolean {
  return !q.claimed && !q.completed;
}

/**
 * Apply one quest progress event. Mirrors the client
 * `updateQuestProgress(type, amount, targetId)` exactly, but returns the
 * new quest list instead of writing a store.
 *
 * Non-finite inputs never advance a quest (they are treated as 0 / no-op),
 * so a corrupt counter can not complete a quest and unlock its reward.
 */
export function applyQuestProgress(
  quests: readonly Quest[],
  type: string,
  amount: number,
  targetId: string | undefined,
  ctx: QuestProgressContext,
): Quest[] {
  const safeAmount = finiteOr(amount, 0);

  if (type === "reach") {
    const efficiency = finiteOr(ctx.powerEfficiency, 0) * 100;
    return quests.map((q) => {
      if (!isOpen(q) || q.type !== "reach") return q;
      const steps = q.steps.map((s) => {
        if (s.completed) return s;
        const current = s.description.toLowerCase().includes("efficiency")
          ? Math.min(Math.round(efficiency), s.target)
          : Math.min(safeAmount, s.target);
        return { ...s, current, completed: current >= s.target };
      });
      return finishQuest(q, steps);
    });
  }

  if (type === "earn") {
    const earned = finiteOr(ctx.totalMoneyEarned, 0);
    return quests.map((q) => {
      if (!isOpen(q) || q.type !== "earn") return q;
      const steps = q.steps.map((s) => {
        if (s.completed) return s;
        const current = Math.min(earned, s.target);
        return { ...s, current, completed: current >= s.target };
      });
      return finishQuest(q, steps);
    });
  }

  if (type === "produce" && targetId) {
    return quests.map((q) => {
      if (!isOpen(q) || q.type !== "produce") return q;
      if (q.targetResource && q.targetResource !== targetId) return q;
      return addToSteps(q, safeAmount);
    });
  }

  if (type === "build" && targetId) {
    return quests.map((q) => {
      if (!isOpen(q) || q.type !== "build") return q;
      if (q.targetBuilding && q.targetBuilding !== targetId) return q;
      return addToSteps(q, safeAmount);
    });
  }

  return quests.map((q) => {
    if (!isOpen(q) || q.type !== type) return q;
    return addToSteps(q, safeAmount);
  });
}

/** Ticks between periodic quest checks (client tick: `newTick % 10 === 0`). */
export const QUEST_TICK_INTERVAL = 10;

export interface TickQuestContext extends QuestProgressContext {
  /** Lifetime produced amount per resource (state.stats.totalResourcesProduced). */
  totalResourcesProduced: Readonly<Record<string, number>>;
}

/**
 * Periodic tick checks (removed client tick L1113-1138), run on ticks where
 * `gameTick % 10 === 0`, after the tick's state is final:
 *   1. reach (power efficiency)
 *   2. earn  (totalMoneyEarned)
 *   3. produce: for each open produce quest with a targetResource,
 *      delta = lifetimeProduced[target] - max(step.current); if delta > 0
 *      the "produce" event is applied with that delta.
 *
 * Divergence from the client (bug fix, documented): the client computed
 * every delta from a snapshot taken before the loop, so two open produce
 * quests on the same resource double-counted. Here each delta is computed
 * from the already-updated list, so the step counter tracks the lifetime
 * total exactly once. With one quest per resource the result is identical.
 * Quests with no steps are skipped (client: Math.max() = -Infinity).
 */
export function applyTickQuestProgress(
  quests: readonly Quest[],
  gameTick: number,
  ctx: TickQuestContext,
): Quest[] {
  if (!Number.isSafeInteger(gameTick) || gameTick % QUEST_TICK_INTERVAL !== 0) {
    return quests as Quest[];
  }
  let next = applyQuestProgress(quests, "reach", 0, undefined, ctx);
  next = applyQuestProgress(next, "earn", 0, undefined, ctx);

  const targets: string[] = [];
  for (const q of next) {
    if (q.type === "produce" && isOpen(q) && q.targetResource) {
      if (!targets.includes(q.targetResource)) targets.push(q.targetResource);
    }
  }
  for (const target of targets) {
    for (let i = 0; i < next.length; i++) {
      const q = next[i];
      if (q.type !== "produce" || !isOpen(q) || q.targetResource !== target) continue;
      if (q.steps.length === 0) continue;
      const produced = finiteOr(ctx.totalResourcesProduced[target], 0);
      const maxStepCurrent = Math.max(...q.steps.map((s) => s.current));
      if (produced > maxStepCurrent) {
        next = applyQuestProgress(next, "produce", produced - maxStepCurrent, target, ctx);
      }
    }
  }
  return next;
}
