// ============================================
// POST /api/market/supply/aggregate
// Recompute global supply/demand from all server_game_state rows.
// Auth: `Authorization: Bearer <CRON_SECRET>` (requireCronSecret, fail
// closed). POST only — GET is not exported (405) because the route mutates.
// Intended callers: a scheduled cron / manual curl with the cron secret.
// (No in-repo caller exists today; /api/market/tick does not call it.)
// Only projections whose `updatedAt` is within MARKET_SUPPLY_STALE_WINDOW_MS
// of the DB clock (now_iso) are aggregated.
//
// Source data shape (per player, in `server_game_state.market_supply`):
//   {
//     production: { iron: 12.3, copper: 5.1, ... },
//     actualConsumption: { iron: 8.0, copper: 4.5, ... },
//     updatedAt: "2026-07-15T00:00:00.000Z"
//   }
//
// PR-BP-2 (V-032): the legacy reader on `full_state.productionSnapshot`
// was silently broken — `stripUIFields` removes that field before
// persistence, so the read was always undefined and every player was
// skipped. We now read the dedicated `market_supply` JSONB column
// populated by `buildMarketSupplyProjection` in
// `src/lib/game/production/snapshot/marketSupplyProjection.ts`.
// Phase 13 invariant kept: `productionSnapshot` stays a UI-only field.
//
// Iteration 9e of DB centralization migration:
//   - paginated server_game_state read routed through
//     db/serverGameState#pageServerGameStateFullState.
//   - upsert_supply_demand RPC stays inline (narrow SQL function, no
//     helper value). Documented inline.
// ============================================

import { NextResponse } from 'next/server';
import { getDbClient } from '@/lib/db/access';
import { pageServerGameStateFullState } from '@/lib/db/game/serverGameState';
import { requireCronSecret } from '@/lib/auth/cronAuth.server';
import { getServerNowISO } from '@/lib/auth/serverTime';
import type { MarketSupplyProjection } from '@/lib/game/production/snapshot/marketSupplyProjection';

const PAGE = 1000;

/**
 * SERVER_TIME_AUDIT B7: a player's projection only counts as live supply
 * when its `updatedAt` is within this window of the DB clock. Players who
 * stopped playing (or whose projection was never refreshed) must not keep
 * contributing their last production rate forever.
 */
export const MARKET_SUPPLY_STALE_WINDOW_MS = 30 * 60 * 1000;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

interface SupplyTotals {
  production: Map<string, number>;
  consumption: Map<string, number>;
  playerCounts: Map<string, number>;
  /** Projections skipped because `updatedAt` was missing, invalid or stale. */
  stale: number;
}

// POST-only: this route WRITES market_supply_demand. There is deliberately
// no GET export (Next answers 405), so a crawler, prefetch or CDN cannot
// trigger the mutation and the route is never cacheable.
export async function POST(request: Request) {
  // B7 / SEC-002: system-trigger route — CRON_SECRET bearer auth, fail closed.
  const authError = requireCronSecret(request);
  if (authError) return authError;

  const startedAtMs = Date.now();

  // The RPC client needs service-role to write market_supply_demand; not
  // routed through a helper because it is a one-off SQL function with no
  // other callers.
  const supabase = getDbClient();
  if (!supabase) {
    return NextResponse.json(
      { error: 'Database not configured' },
      { status: 503, headers: NO_STORE },
    );
  }

  // Staleness is judged against the authoritative DB clock, never the host.
  let nowMs: number;
  try {
    nowMs = Date.parse(await getServerNowISO(supabase));
  } catch (err) {
    console.error('[aggregate-supply] DB clock unavailable:', err);
    return NextResponse.json(
      { error: 'Server time unavailable', code: 'SERVER_TIME_UNAVAILABLE' },
      { status: 503, headers: NO_STORE },
    );
  }

  const totals: SupplyTotals = {
    production: new Map(),
    consumption: new Map(),
    playerCounts: new Map(),
    stale: 0,
  };
  const playersScanned = await collectSupplyDemandPages(0, totals, nowMs);
  if (playersScanned === null) {
    return NextResponse.json(
      { error: 'Read failed' },
      { status: 500, headers: NO_STORE },
    );
  }

  // 2. Upsert into market_supply_demand
  const resources = new Set([...totals.production.keys(), ...totals.consumption.keys()]);
  const writeResults = await Promise.all([...resources].map(async (resource) => {
    const production = totals.production.get(resource) ?? 0;
    const consumption = totals.consumption.get(resource) ?? 0;
    const playerCount = totals.playerCounts.get(resource) ?? 0;
    const { error: rpcError } = await supabase.rpc('upsert_supply_demand', {
      p_resource: resource,
      p_production: production,
      p_consumption: consumption,
      p_player_count: playerCount,
    });
    if (rpcError) {
      console.error(`[aggregate-supply] upsert failed for ${resource}:`, rpcError.message);
      return false;
    }
    return true;
  }));
  const written = writeResults.filter(Boolean).length;
  const failed = writeResults.length - written;

  // SEC-002: partial write failure is not success.
  if (failed > 0) {
    return NextResponse.json(
      {
        success: false,
        error: 'Supply aggregate write failed',
        code: 'SUPPLY_WRITE_FAILED',
        resourcesAggregated: written,
        resourcesFailed: failed,
      },
      { status: 500, headers: NO_STORE },
    );
  }

  return NextResponse.json(
    {
      success: true,
      playersScanned,
      playersStale: totals.stale,
      resourcesAggregated: written,
      durationMs: Math.max(0, Date.now() - startedAtMs),
    },
    { headers: NO_STORE },
  );
}

/**
 * True when the projection's `updatedAt` is a valid timestamp within
 * MARKET_SUPPLY_STALE_WINDOW_MS of the DB clock (either side, so a bogus
 * far-future timestamp cannot pin a projection as fresh forever).
 */
function isFreshProjection(updatedAt: unknown, nowMs: number): boolean {
  if (typeof updatedAt !== 'string') return false;
  const updatedMs = Date.parse(updatedAt);
  if (!Number.isFinite(updatedMs)) return false;
  return Math.abs(nowMs - updatedMs) <= MARKET_SUPPLY_STALE_WINDOW_MS;
}

async function collectSupplyDemandPages(
  offset: number,
  totals: SupplyTotals,
  nowMs: number,
): Promise<number | null> {
  const { production: productionTotals, consumption: consumptionTotals, playerCounts } = totals;
  const page = await pageServerGameStateFullState(offset, PAGE);
  if (page === null) return null;
  if (page.rows.length === 0) return 0;

  let playersScanned = 0;
  for (const row of page.rows) {
    playersScanned += 1;
    // PR-BP-2 (V-032): read server-only supply projection. The previous
    // implementation read `fullState.productionSnapshot`, which
    // `stripUIFields` strips before persistence; the projection column
    // survives the strip and is the canonical server-authoritative
    // source for the aggregate cron.
    const projection = row.market_supply as MarketSupplyProjection | null;
    if (!projection || typeof projection !== 'object') continue;
    // B7: an abandoned/never-refreshed projection is not live supply.
    if (!isFreshProjection(projection.updatedAt, nowMs)) {
      totals.stale += 1;
      continue;
    }

    // A player counts once per resource they produce OR consume — judged
    // on THIS player's projection, not on the global production map (which
    // made a consumer-only player invisible whenever anyone else had
    // already produced that resource).
    const countedForPlayer = new Set<string>();

    for (const [resource, value] of Object.entries(projection.production ?? {})) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
      productionTotals.set(resource, (productionTotals.get(resource) ?? 0) + value);
      countedForPlayer.add(resource);
    }

    for (const [resource, value] of Object.entries(projection.actualConsumption ?? {})) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) continue;
      consumptionTotals.set(resource, (consumptionTotals.get(resource) ?? 0) + value);
      countedForPlayer.add(resource);
    }

    for (const resource of countedForPlayer) {
      playerCounts.set(resource, (playerCounts.get(resource) ?? 0) + 1);
    }
  }

  if (!page.hasMore) return playersScanned;
  const laterPlayersScanned = await collectSupplyDemandPages(
    offset + PAGE,
    totals,
    nowMs,
  );
  return laterPlayersScanned === null
    ? null
    : playersScanned + laterPlayersScanned;
}
