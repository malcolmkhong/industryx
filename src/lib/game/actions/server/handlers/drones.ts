import type { GameConfig } from "@/lib/game/config/config";
import {
  validateBuyDroneAction,
  validateCollectDroneAction,
  validateStartDroneMissionAction,
  validateUpgradeDroneAction,
} from "@/lib/game/production/engine/serverEngine.server";
import { generateDroneMissionsFromState } from "@/lib/game/shared/utils/saveMigration/droneMissionGenerator";
import type { DroneMission, GameState } from "@/lib/game/shared/types/types";
import type { ActionResponse } from "../shared/actionTypes";

/**
 * Server-derived drone mission catalog (T4).
 *
 * Built from the authoritative server game state's buildings and the
 * Supabase-loaded action config building definitions. Client-supplied
 * mission duration / fuel / reward fields are ignored entirely.
 */
function serverDroneMissionCatalog(
  gameState: Partial<GameState>,
  config: GameConfig,
): DroneMission[] {
  const buildings = Array.isArray(gameState.buildings) ? gameState.buildings : [];
  return generateDroneMissionsFromState({ buildings }, config.buildings);
}

export function handleStartDroneMissionAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
  config: GameConfig,
): ActionResponse {
  const missionId = payload.missionId;
  const droneId = payload.droneId;

  if (typeof missionId !== "string" || !missionId) {
    return { valid: false, error: "Missing missionId in payload" };
  }
  if (typeof droneId !== "string" || !droneId) {
    return { valid: false, error: "Missing droneId in payload" };
  }

  // Legacy payload fields (missionFuelCost, missionBaseTicks) are accepted
  // for backward compatibility but intentionally ignored.
  return validateStartDroneMissionAction(
    missionId,
    droneId,
    gameState,
    serverDroneMissionCatalog(gameState, config),
  );
}

/** Buy a drone: price + fleet cap come from server rules; payload is unused. */
export function handleBuyDroneAction(gameState: Partial<GameState>): ActionResponse {
  return validateBuyDroneAction(gameState);
}

/** Upgrade one drone track; only identifiers are read from the payload. */
export function handleUpgradeDroneAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
): ActionResponse {
  return validateUpgradeDroneAction(payload.droneId, payload.upgradeType, gameState);
}

export function handleCollectDroneAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
  config: GameConfig,
): ActionResponse {
  const droneId = payload.droneId;

  if (typeof droneId !== "string" || !droneId) {
    return { valid: false, error: "Missing droneId in payload" };
  }

  // Legacy payload fields (rewardMoney, rewardResearchPoints,
  // rewardResources) are accepted for backward compatibility but ignored.
  return validateCollectDroneAction(
    droneId,
    gameState,
    serverDroneMissionCatalog(gameState, config),
  );
}
