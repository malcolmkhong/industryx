// ============================================
// applyElapsedTicks.ts — Phase 7 server tick injection.
//
// Server owns game time. Every authoritative action endpoint (and the
// live-tick endpoint) calls this helper BEFORE running its action handler.
// The helper:
//
//   1. Reads the authoritative server timestamp via the `now_iso()` RPC
//      (Postgres CURRENT_TIMESTAMP, immune to Node clock drift).
//   2. Loads the current GameConfig from Supabase (cached after first load)
//      and the tick-settlement tunables (tick_interval_ms,
//      max_offline_ticks, min_offline_ms, maxTickRatePerSecond).
//   3. Converts the time since `last_tick_at` into ticks with the shared
//      `computeTickSettlement()` math (same math as /offline-progress —
//      SERVER_TIME_AUDIT T1/T10/A8). The full gap is credited up to the
//      catch-up cap; the sub-tick remainder is carried via `nextTickAt`.
//   4. If ticks > 0, calls `runServerTicks()` server-side and, when the gap
//      counts as an offline absence, folds the earnings into the
//      server-owned `_offlineSettlement` summary (offline dialog, T10).
//   5. Returns the post-tick state and the cursor the caller MUST persist
//      as `last_tick_at` (`nextTickAt`, never `serverNow` blindly).
//
// See docs/SERVER_TIME_AUDIT.md.
// ============================================

import { getDbClient } from '@/lib/db/access';
import { runServerTicks } from "@/lib/game/production/engine/serverEngine.server";
import { getServerNowISO } from "@/lib/auth/serverTime";
import {
  computeTickSettlement,
  parseCursorTimestamp,
  type TickSettlement,
} from "@/lib/game/production/engine/tick/elapsedTickSettlement";
import { loadTickSettlementContext } from "@/lib/game/actions/server/shared/tickSettlementContext";
import { foldOfflineSettlement } from "@/lib/game/actions/server/shared/offlineSettlementSummary";
import type { ServerGameData } from "@/lib/game/shared/types/types";
import type { ProductionSnapshot } from "@/lib/game/production/productionCalculator";

export interface ApplyElapsedResult {
  /**
   * Updated state after applying elapsed ticks. Caller should use this in
   * place of `state.full_state` for any subsequent read or action.
   * Phase 13: returns pure ServerGameData (no UI flags).
   */
  state: ServerGameData;
  /** Number of ticks actually applied (0 if no whole tick elapsed). */
  elapsedTicks: number;
  /**
   * Authoritative server timestamp (Postgres CURRENT_TIMESTAMP via
   * now_iso()).
   */
  serverNow: string;
  /**
   * Cursor to persist as `last_tick_at`. Advances only by the time that
   * was converted into ticks (remainder carries over), or to `serverNow`
   * when the catch-up cap forfeited the excess. Equals the input cursor
   * when 0 ticks were applied; equals `serverNow` when there was no
   * cursor yet (initialization).
   */
  nextTickAt: string;
  /** Full settlement breakdown (null when there was no cursor yet). */
  settlement: TickSettlement | null;
  /**
   * ProductionSnapshot for the post-tick state. `null` when no ticks
   * were applied (no new authoritative snapshot to install).
   *
   * Phase 13 invariant preserved: snapshot stays a response/UI value and
   * is NEVER persisted inside `full_state`.
   */
  productionSnapshot: ProductionSnapshot | null;
}

/**
 * Compute elapsed ticks between `last_tick_at` and authoritative server
 * now, then apply those ticks via `runServerTicks()`.
 *
 * Fail-closed: any DB, config, timestamp or speed error throws. The caller
 * MUST surface that as an error response (5xx); do not silently proceed
 * with stale state.
 */
export async function applyElapsedTicks(
  currentState: ServerGameData,
  lastTickAt: string | null,
  gameSpeed: number,
): Promise<ApplyElapsedResult> {
  // Shared with /offline-progress (SERVER_TIME item 9): same engine config
  // and tick tunables on both settlement paths. Throws (fail closed) when
  // the balance, game config or tunables are unavailable / invalid.
  const { config, settlementConfig } = await loadTickSettlementContext();

  const supabase = getDbClient();
  if (!supabase) {
    throw new Error("[applyElapsedTicks] Supabase service role not configured");
  }

  // Centralized time-source helper (BUG-074): throws on RPC error, never
  // falls back to the Node clock.
  const serverNow = await getServerNowISO(supabase);

  // V-031: fail-closed on invalid game speed (no silent clamp).
  if (!Number.isFinite(gameSpeed) || gameSpeed <= 0) {
    throw new RangeError(
      `[applyElapsedTicks] Invalid game speed: ${gameSpeed}. ` +
        `Per RULES.md [SEC-002]: refuse to proceed.`,
    );
  }

  // No prior tick timestamp → brand-new state. No ticks; caller
  // initializes the cursor at serverNow.
  if (!lastTickAt) {
    return {
      state: currentState,
      elapsedTicks: 0,
      serverNow,
      nextTickAt: serverNow,
      settlement: null,
      productionSnapshot: null,
    };
  }

  let serverNowMs: number;
  let lastTickMs: number;
  try {
    serverNowMs = parseCursorTimestamp("serverNow", serverNow);
    lastTickMs = parseCursorTimestamp("lastTickAt", lastTickAt);
  } catch {
    throw new Error(
      `[applyElapsedTicks] Invalid timestamp format: serverNow=${serverNow}, lastTickAt=${lastTickAt}`,
    );
  }

  const settlement = computeTickSettlement(
    lastTickMs,
    serverNowMs,
    gameSpeed,
    settlementConfig,
  );

  if (settlement.ticks <= 0) {
    // Negative / sub-tick elapsed: cursor unchanged, remainder kept.
    return {
      state: currentState,
      elapsedTicks: 0,
      serverNow,
      nextTickAt: lastTickAt,
      settlement,
      productionSnapshot: null,
    };
  }

  const nextTickAt =
    settlement.nextCursorMs === serverNowMs
      ? serverNow
      : new Date(settlement.nextCursorMs).toISOString();

  const result = runServerTicks(currentState, settlement.ticks, config);
  const state = foldOfflineSettlement(
    currentState,
    result.newState,
    settlement,
    settlementConfig.minOfflineMs,
    serverNow,
  );
  return {
    state,
    elapsedTicks: settlement.ticks,
    serverNow,
    nextTickAt,
    settlement,
    productionSnapshot: result.productionSnapshot,
  };
}
