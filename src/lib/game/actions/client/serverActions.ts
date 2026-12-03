// ============================================
// IndustriaX: Server Action Validation
// Client-side wrapper that validates game actions
// through the server before applying them locally.
// ============================================

"use client";

import type { ServerGameData } from "@/lib/game/shared/types/types";
import { actionEndpoint } from "./endpoints";
import {
  networkErrorToResult,
  statusToError,
  unknownStatusToError,
} from "./errorMapper";
import { buildActionRequestBody } from "./requestBuilder";
import { parseActionResponse } from "./responseParser";
import {
  getCurrentUserId,
  isServerValidationActive,
} from "./validationState";

export {
  disableServerValidation,
  initServerValidation,
  isServerValidationActive,
} from "./validationState";

export async function submitActionToServer(
  actionType: string,
  payload: Record<string, unknown>,
  requestId?: string,
): Promise<{
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
}> {
  const currentUserId = getCurrentUserId();
  if (!isServerValidationActive() || !currentUserId) {
    // Not logged in - all actions are local-only.
    return { valid: true };
  }

  try {
    const res = await fetch(actionEndpoint(actionType), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        buildActionRequestBody(currentUserId, actionType, payload, requestId),
      ),
    });

    const mappedStatus = statusToError(res.status);
    if (mappedStatus) return mappedStatus;

    if (!res.ok) {
      return unknownStatusToError(res);
    }

    return parseActionResponse(
      (await res.json()) as {
        valid: boolean;
        error?: string;
        correctedState?: unknown;
      },
    );
  } catch (err) {
    return networkErrorToResult(err);
  }
}

/**
 * Validate a game speed change through the server.
 * This is the most commonly abused action.
 */
export function validateGameSpeed(
  speed: number,
  requestId?: string,
): Promise<{ valid: boolean; error?: string }> {
  // Client-side pre-check.
  if (![1, 2, 5, 10].includes(speed)) {
    return Promise.resolve({
      valid: false,
      error: `Invalid game speed: ${speed}`,
    });
  }

  return submitActionToServer("set_game_speed", { speed }, requestId);
}

/**
 * Validate a build action through the server.
 */
export function validateBuildAction(
  buildingType: string,
  requestId?: string,
): Promise<{ valid: boolean; error?: string }> {
  return submitActionToServer("build", { buildingType }, requestId);
}

/**
 * Validate a research action through the server.
 */
export function validateResearchAction(
  researchId: string,
  requestId?: string,
): Promise<{ valid: boolean; error?: string }> {
  return submitActionToServer("research", { researchId }, requestId);
}

/**
 * Validate a sell action through the server.
 */
export function validateSellAction(
  resource: string,
  amount: number,
  requestId?: string,
): Promise<{ valid: boolean; error?: string }> {
  return submitActionToServer("sell_market", { resource, amount }, requestId);
}

/**
 * Validate a buy action through the server.
 */
export function validateBuyAction(
  resource: string,
  amount: number,
  requestId?: string,
): Promise<{ valid: boolean; error?: string }> {
  return submitActionToServer("buy_market", { resource, amount }, requestId);
}

/**
 * Validate an upgrade action through the server.
 */
export function validateUpgradeAction(
  buildingId: string,
  requestId?: string,
): Promise<{ valid: boolean; error?: string }> {
  return submitActionToServer("upgrade", { buildingId }, requestId);
}

/** User-facing reason shown whenever a save import is attempted. */
export const SAVE_IMPORT_DISABLED_MESSAGE =
  "Save import is disabled. Your progress is stored and verified on the server, " +
  "so it cannot be replaced with a save file. Sign in on any device to continue your game.";

/**
 * Save import is DISABLED (SEC-001).
 *
 * Importing a save means replacing the server-authoritative game state with
 * client-supplied data. Even a server-signed export from the same account
 * would allow rollback/duplication (export while rich, spend, re-import),
 * so no signature scheme makes it safe without version/nonce binding. The
 * sync route also no longer accepts economy fields, so the old path
 * (`POST /api/game/state/sync` with the whole save) can never succeed.
 * Always fails closed with a clear message; never touches the network.
 */
export function validateImportSave(
  _saveData: Record<string, unknown>,
): Promise<{ valid: boolean; error?: string; violations?: string[] }> {
  return Promise.resolve({
    valid: false,
    error: SAVE_IMPORT_DISABLED_MESSAGE,
    violations: ["SAVE_IMPORT_DISABLED"],
  });
}
