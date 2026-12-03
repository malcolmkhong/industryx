import {
  validateCollectPayoutAction,
  validateSetPayoutAutoCollectAction,
} from "@/lib/game/production/engine/serverEngine.server";
import type { GameState } from "@/lib/game/shared/types/types";
import type { ActionResponse } from "../shared/actionTypes";

export function handleCollectPayoutAction(
  gameState: Partial<GameState>,
): ActionResponse {
  return validateCollectPayoutAction(gameState);
}

/** `set_payout_auto_collect` — payload `{ autoCollect: boolean }`. */
export function handleSetPayoutAutoCollectAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
): ActionResponse {
  return validateSetPayoutAutoCollectAction(payload.autoCollect, gameState);
}
