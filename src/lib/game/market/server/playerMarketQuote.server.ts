// ============================================
// playerMarketQuote — server-side market quote shown to players.
//
// `server_market_state.prices` is the RAW price series written by the
// market tick. The active global market event (`active_global_event`,
// owned by the market worker's scheduler) is applied here, at read time,
// using the DB clock — never by multiplying the stored series (which would
// compound every tick). Trades apply the same multipliers in
// /api/market/trades/execute via `resolveGlobalMarketQuoteMultipliers`.
//
// Fail closed (SEC-002): when an event is stored but the DB clock is
// unavailable, or the stored event is malformed, no quote is produced.
// ============================================

import { getDbClient } from "@/lib/db/access";
import { getServerNowISOOrNull } from "@/lib/auth/serverTime";
import type { MarketStateSnapshot } from "@/lib/db/game/market";
import {
  applyGlobalMarketQuoteMultipliers,
  resolvePlayerGlobalMarketEvent,
  type PlayerActiveGlobalMarketEvent,
} from "./globalMarketEventQuote";

export type PlayerMarketState = Omit<MarketStateSnapshot, "active_global_event"> & {
  /** Active global market event (already applied to `prices`), or null. */
  activeGlobalEvent: PlayerActiveGlobalMarketEvent | null;
  /** DB-clock ISO used to evaluate the event; only present when read. */
  serverTime?: string;
};

export type PlayerMarketQuoteResult =
  | { ok: true; state: PlayerMarketState }
  | { ok: false; reason: "server_time_unavailable" | "invalid_global_event" };

/**
 * Turn the raw market row into the player-facing quote: strips the raw
 * event column and applies its multipliers to `prices` when it is active
 * at DB time. No event stored → no clock read (keeps the 10 s poll cheap).
 */
export async function buildPlayerMarketQuote(
  snapshot: MarketStateSnapshot,
): Promise<PlayerMarketQuoteResult> {
  const { active_global_event: activeEvent, ...rest } = snapshot;
  if (activeEvent === null || activeEvent === undefined) {
    return { ok: true, state: { ...rest, activeGlobalEvent: null } };
  }

  const supabase = getDbClient();
  const nowIso = supabase ? await getServerNowISOOrNull(supabase) : null;
  const nowMs = nowIso ? Date.parse(nowIso) : Number.NaN;
  if (!nowIso || !Number.isFinite(nowMs)) {
    return { ok: false, reason: "server_time_unavailable" };
  }

  const resolved = resolvePlayerGlobalMarketEvent(activeEvent, nowMs);
  if (!resolved.ok) return { ok: false, reason: resolved.reason };

  const state: PlayerMarketState = {
    ...rest,
    activeGlobalEvent: resolved.event,
    serverTime: nowIso,
  };
  if (resolved.event === null || !Array.isArray(state.prices)) {
    return { ok: true, state };
  }

  return {
    ok: true,
    state: {
      ...state,
      prices: applyGlobalMarketQuoteMultipliers(
        state.prices,
        resolved.multipliers,
      ),
    },
  };
}
