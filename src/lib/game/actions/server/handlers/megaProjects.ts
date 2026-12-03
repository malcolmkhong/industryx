import type { GameConfig } from "@/lib/game/config/config";
import {
  validateContributeMegaProjectAction,
  validateStartMegaProjectAction,
} from "@/lib/game/production/engine/serverEngine.server";
import type { GameState } from "@/lib/game/shared/types/types";
import type { ActionResponse } from "../shared/actionTypes";

export function handleStartMegaProjectAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
  config: GameConfig,
): ActionResponse {
  return validateStartMegaProjectAction(payload.projectType, gameState, config);
}

export function handleContributeMegaProjectAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
  config: GameConfig,
): ActionResponse {
  return validateContributeMegaProjectAction(payload.projectType, gameState, config);
}
