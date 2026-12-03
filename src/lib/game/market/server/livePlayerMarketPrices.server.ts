// ============================================
// livePlayerMarketPrices — live player-facing market prices for
// server-authoritative sell/buy actions.
//
// Same source and event handling as GET /api/market/state and
// /api/market/trades/execute: the raw `server_market_state.prices` series
// with the active global market event applied at DB time
// (`buildPlayerMarketQuote`). The per-player saved `full_state.market`
// snapshot is never used for pricing — it is stale and client-shaped.
//
// Fail closed (SEC-002): DB unavailable, market row missing, malformed
// price series, or an unevaluable global event → no prices.
// ============================================

import { getMarketState } from "@/lib/db/game/market";
import { buildPlayerMarketQuote } from "./playerMarketQuote.server";

export interface LiveMarketPrice {
  resource: string;
  currentPrice: number;
}

export type LiveMarketPricesResult =
  | { ok: true; prices: LiveMarketPrice[] }
  | { ok: false; error: string };

export const LIVE_MARKET_UNAVAILABLE_ERROR =
  "Market pricing unavailable. Please try again shortly.";

/** Keep only well-formed `{ resource, currentPrice }` entries. */
export function parseLiveMarketPrices(raw: unknown): LiveMarketPrice[] | null {
  if (!Array.isArray(raw)) return null;
  const out: LiveMarketPrice[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const { resource, currentPrice } = entry as {
      resource?: unknown;
      currentPrice?: unknown;
    };
    if (typeof resource !== "string" || !resource) continue;
    if (typeof currentPrice !== "number") continue;
    // Non-finite / non-positive prices are kept so the validator rejects
    // that resource explicitly instead of reporting "no market".
    out.push({ resource, currentPrice });
  }
  return out;
}

export async function loadLivePlayerMarketPrices(): Promise<LiveMarketPricesResult> {
  let snapshot: Awaited<ReturnType<typeof getMarketState>>;
  try {
    snapshot = await getMarketState();
  } catch (err) {
    console.error("[LiveMarketPrices] market state read failed:", err);
    return { ok: false, error: LIVE_MARKET_UNAVAILABLE_ERROR };
  }
  if (!snapshot) return { ok: false, error: LIVE_MARKET_UNAVAILABLE_ERROR };

  const quote = await buildPlayerMarketQuote(snapshot);
  if (!quote.ok) {
    console.error("[LiveMarketPrices] global market event quote failed:", quote.reason);
    return { ok: false, error: LIVE_MARKET_UNAVAILABLE_ERROR };
  }

  const prices = parseLiveMarketPrices(quote.state.prices);
  if (!prices || prices.length === 0) {
    return { ok: false, error: LIVE_MARKET_UNAVAILABLE_ERROR };
  }
  return { ok: true, prices };
}
