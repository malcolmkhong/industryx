import { NextResponse, type NextRequest } from "next/server";
import { getDbClient } from '@/lib/db/access';
import { getServerNowISOOrNull, parseIsoToEpochMs } from '@/lib/auth/serverTime';

const DEFAULT_HOURS = 24;
const MAX_HOURS = 168;
// Time-windowed market data: never cache (SERVER_TIME_AUDIT B6).
const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export async function GET(request: NextRequest) {
  const supabase = getDbClient();
  if (!supabase) {
    return NextResponse.json({ error: 'Database unavailable' }, { status: 503, headers: NO_STORE });
  }

  const { searchParams } = new URL(request.url);
  const resourceId = searchParams.get('resource');
  const hoursParam = Number(searchParams.get('hours'));
  const hours = Number.isFinite(hoursParam) && hoursParam > 0
    ? Math.min(hoursParam, MAX_HOURS)
    : DEFAULT_HOURS;

  // Window anchor + fetchedAt come from the authoritative DB clock (same
  // helper as heartbeat / trades), never Node Date.now(). Fail closed.
  const nowIso = await getServerNowISOOrNull(supabase);
  const nowMs = parseIsoToEpochMs(nowIso);
  if (!nowIso || nowMs === null) {
    console.error('[MarketHistory] DB clock unavailable');
    return NextResponse.json(
      { error: 'Server time unavailable', code: 'SERVER_TIME_UNAVAILABLE' },
      { status: 503, headers: NO_STORE },
    );
  }

  const since = new Date(nowMs - hours * 60 * 60 * 1000).toISOString();

  let query = supabase
    .from('game_config_market_history')
    .select('resource_id, base_price, market_phase, game_tick, recorded_at')
    .gte('recorded_at', since)
    .order('recorded_at', { ascending: true });

  if (resourceId) {
    query = query.eq('resource_id', resourceId);
  }

  const { data, error } = await query;

  if (error) {
    // Log the DB error server-side only; never leak it to the client.
    console.error('[MarketHistory] query failed:', error);
    return NextResponse.json(
      { error: 'Market history unavailable', code: 'MARKET_HISTORY_UNAVAILABLE' },
      { status: 500, headers: NO_STORE },
    );
  }

  return NextResponse.json({
    history: data ?? [],
    hours,
    resource: resourceId,
    fetchedAt: nowMs,
  }, { headers: NO_STORE });
}
