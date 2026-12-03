import type { GameConfig } from "@/lib/game/config/config";
import { validateLoadBlueprintAction } from "@/lib/game/production/engine/serverEngine.server";
import type { GameState } from "@/lib/game/shared/types/types";
import type { ActionResponse } from "../shared/actionTypes";

/**
 * Apply a blueprint layout. The payload carries only `{ type, count }`
 * targets; every building is priced, unlock-checked and paid for on the
 * server through the regular build validator.
 */
export function handleLoadBlueprintAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
  config: GameConfig,
): ActionResponse {
  return validateLoadBlueprintAction(payload.buildings, gameState, config);
}
