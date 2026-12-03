// Server-authoritative trade validators (sell + buy).
//
// Validates input args, market entry existence, price sanity, availability /
// capacity. Delegates state mutation to applySellMutation / applyBuyMutation.
//
// Pricing source: `liveMarket` is the LIVE player quote (server_market_state
// with the active global market event applied, see
// livePlayerMarketPrices.server), supplied by the action handler. The saved
// per-player `state.market` snapshot is stale and is never used for pricing.
// A missing/empty live market fails closed (SEC-002).

import { getBalance } from "../../../config/balance/balanceConfig";
import { applySellMutation, applyBuyMutation } from "../mutators/trade";
import type { ResourceType, ServerGameData } from "../../../shared/types/types";

/** Live market price entry (resource + event-adjusted current price). */
export interface TradeMarketPrice {
  resource: string;
  currentPrice: number;
}

type TradeValidationResult = {
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
};

function findLivePrice(
  resource: string,
  liveMarket: readonly TradeMarketPrice[] | null | undefined,
): { ok: true; price: number } | { ok: false; error: string } {
  if (!Array.isArray(liveMarket) || liveMarket.length === 0) {
    return { ok: false, error: "Market pricing unavailable" };
  }
  const marketEntry = liveMarket.find((m) => m.resource === resource);
  if (!marketEntry) {
    return { ok: false, error: `No market found for resource "${resource}"` };
  }
  if (!Number.isFinite(marketEntry.currentPrice) || marketEntry.currentPrice <= 0) {
    return {
      ok: false,
      error: `Market price for ${resource} is invalid (${marketEntry.currentPrice})`,
    };
  }
  return { ok: true, price: marketEntry.currentPrice };
}

export function validateSellAction(
  resource: string,
  amount: number,
  state: Partial<ServerGameData>,
  liveMarket: readonly TradeMarketPrice[] | null | undefined,
): TradeValidationResult {
  if (!resource || typeof resource !== "string") {
    return { valid: false, error: "Missing resource in payload" };
  }
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) {
    return {
      valid: false,
      error: `Invalid amount: ${amount}. Must be a positive integer.`,
    };
  }

  const live = findLivePrice(resource, liveMarket);
  if (!live.ok) return { valid: false, error: live.error };
  const currentPrice = live.price;

  const resources = state.resources ?? {};
  const available = resources[resource as ResourceType] ?? 0;
  if (available < amount) {
    return {
      valid: false,
      error: `Not enough ${resource} to sell. Have ${Math.floor(available)}, want to sell ${amount}`,
    };
  }

  const sellMultiplier = getBalance().market.baseSellMultiplier;
  const sellRevenue = currentPrice * amount * sellMultiplier;

  if (!Number.isFinite(sellRevenue) || sellRevenue < 0) {
    return {
      valid: false,
      error: `Computed sell price is non-finite (price=${currentPrice}, multiplier=${sellMultiplier})`,
    };
  }

  return {
    valid: true,
    correctedState: applySellMutation({ resource, amount, currentPrice }, state),
  };
}

export function validateBuyAction(
  resource: string,
  amount: number,
  state: Partial<ServerGameData>,
  liveMarket: readonly TradeMarketPrice[] | null | undefined,
): TradeValidationResult {
  if (!resource || typeof resource !== "string") {
    return { valid: false, error: "Missing resource in payload" };
  }
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isInteger(amount)) {
    return {
      valid: false,
      error: `Invalid amount: ${amount}. Must be a positive integer.`,
    };
  }

  const live = findLivePrice(resource, liveMarket);
  if (!live.ok) return { valid: false, error: live.error };
  const currentPrice = live.price;

  const markup = getBalance().market.buyPriceMarkup;
  const totalCost = currentPrice * amount * markup;

  if (!Number.isFinite(totalCost) || totalCost < 0) {
    return {
      valid: false,
      error: `Computed buy cost is non-finite (price=${currentPrice}, markup=${markup})`,
    };
  }

  const money = state.money ?? 0;
  if (money < totalCost) {
    return {
      valid: false,
      error: `Not enough money. Need $${Math.floor(totalCost)}, have $${Math.floor(money)}`,
    };
  }

  const resources = state.resources ?? {};
  const currentAmount = resources[resource as ResourceType] ?? 0;
  const capacity =
    state.resourceCapacity?.[resource as ResourceType] ?? Infinity;
  const proposedAmount = currentAmount + amount;
  if (proposedAmount > capacity) {
    return {
      valid: false,
      error: `Storage full. Have ${Math.floor(currentAmount)}, capacity ${Math.floor(capacity)}, trying to add ${amount}`,
    };
  }

  return {
    valid: true,
    correctedState: applyBuyMutation(
      { resource, amount, proposedAmount, currentPrice },
      state,
    ),
  };
}
