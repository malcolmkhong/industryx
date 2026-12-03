import {
  validateBuyAction,
  validateSellAction,
} from "@/lib/game/production/engine/serverEngine.server";
import { loadLivePlayerMarketPrices } from "@/lib/game/market/server/livePlayerMarketPrices.server";
import type { GameState } from "@/lib/game/shared/types/types";
import type { ActionResponse } from "../shared/actionTypes";

type TradePayload =
  | { ok: true; resource: string; amount: number }
  | { ok: false; response: ActionResponse };

function readTradePayload(payload: Record<string, unknown>): TradePayload {
  const resource = payload.resource;
  const amount = payload.amount;
  if (typeof resource !== "string" || !resource) {
    return { ok: false, response: { valid: false, error: "Missing resource in payload" } };
  }
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, response: { valid: false, error: "Invalid amount in payload" } };
  }
  return { ok: true, resource, amount };
}

/**
 * Sell/buy are priced from the LIVE market quote (same source and global
 * event multipliers as /api/market/state and /api/market/trades/execute),
 * never from the player's saved `full_state.market`. Market unavailable →
 * reject (fail closed).
 */
export async function handleSellAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
): Promise<ActionResponse> {
  const parsed = readTradePayload(payload);
  if (!parsed.ok) return parsed.response;

  const live = await loadLivePlayerMarketPrices();
  if (!live.ok) return { valid: false, error: live.error };

  return validateSellAction(parsed.resource, parsed.amount, gameState, live.prices);
}

export async function handleBuyAction(
  payload: Record<string, unknown>,
  gameState: Partial<GameState>,
): Promise<ActionResponse> {
  const parsed = readTradePayload(payload);
  if (!parsed.ok) return parsed.response;

  const live = await loadLivePlayerMarketPrices();
  if (!live.ok) return { valid: false, error: live.error };

  return validateBuyAction(parsed.resource, parsed.amount, gameState, live.prices);
}
