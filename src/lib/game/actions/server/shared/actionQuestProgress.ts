// Server-authoritative quest progress for player actions.
//
// Before the server-authoritative move, the client store actions called
// `updateQuestProgress(type, 1[, target])` after a successful action:
//   buildBuilding  → ("build", 1, buildingType)   buildingsActions.ts
//   sellResource   → ("sell", 1)                  marketActions.ts
//   startResearch  → ("research", 1)              researchActions.ts
//   buildTransport → ("transport", 1)             transportActions.ts
//   hireWorker     → ("worker", 1)                workersActions.ts
//   fulfillContract→ ("contract", 1)              contractsActions.ts
//   doPrestige     → ("prestige", 1)  (applied to the post-reset quests)
// Quests are server-owned (`claim_quest` requires `quest.completed` on the
// server row), so the same events are now applied here, in the action
// pipeline, with the shared rules (`progression/quests/questProgressRules`).
//
// Only valid, state-changing results get the event: a rejected action
// never advances a quest. The quest list is taken from the handler's
// correctedState when it carries one (prestige returns the reset state)
// and from the settled server row otherwise.

import type { GameState, Quest } from "@/lib/game/shared/types/types";
import { applyQuestProgress } from "@/lib/game/progression/quests/questProgressRules";
import type { ActionResponse, ActionType } from "./actionTypes";

interface ActionQuestEvent {
  type: Quest["type"];
  target?: (payload: Record<string, unknown>) => string | undefined;
}

export const ACTION_QUEST_EVENTS: Partial<Record<ActionType, ActionQuestEvent>> = {
  build: {
    type: "build",
    target: (payload) =>
      typeof payload.buildingType === "string" && payload.buildingType.length > 0
        ? payload.buildingType
        : undefined,
  },
  sell: { type: "sell" },
  research: { type: "research" },
  transport: { type: "transport" },
  hire_worker: { type: "worker" },
  fulfill_contract: { type: "contract" },
  do_prestige: { type: "prestige" },
};

/**
 * Return `result` with the action's quest event applied to
 * `correctedState.quests`. Pure; returns `result` unchanged when the
 * action has no quest event, was rejected, or no quest list exists.
 */
export function withActionQuestProgress(
  action: ActionType,
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
  result: ActionResponse,
): ActionResponse {
  const event = ACTION_QUEST_EVENTS[action];
  if (!event || !result.valid || !result.correctedState) return result;

  const corrected = result.correctedState;
  const quests = Array.isArray(corrected.quests)
    ? corrected.quests
    : Array.isArray(gameState.quests)
      ? gameState.quests
      : null;
  if (!quests) return result;

  const powerEfficiency =
    corrected.powerGrid?.efficiency ?? gameState.powerGrid?.efficiency ?? 0;
  const totalMoneyEarned =
    corrected.totalMoneyEarned ?? gameState.totalMoneyEarned ?? 0;

  return {
    ...result,
    correctedState: {
      ...corrected,
      quests: applyQuestProgress(quests, event.type, 1, event.target?.(payload), {
        powerEfficiency,
        totalMoneyEarned,
      }),
    },
  };
}
