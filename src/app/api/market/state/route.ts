// ============================================
// GET /api/market/state
// Returns current global market prices + news
// Read by all players every 10 seconds
// ============================================

import { NextResponse } from 'next/server';
import { getMarketState } from '@/lib/db/game/market';
import { buildPlayerMarketQuote } from '@/lib/game/market/server/playerMarketQuote.server';

export async function GET() {
  const data = await getMarketState();

  // Fail closed: when the database is unreachable, not configured, or the
  // market row is missing, report it instead of serving an empty market as
  // success. Clients keep their last snapshot and back off on non-2xx.
  if (!data) {
    return NextResponse.json(
      { error: 'market_unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  // Apply the active global market event (if any) to the quote at DB time.
  // The raw stored series is never multiplied. Fail closed when the event
  // cannot be evaluated (DB clock unavailable / malformed event).
  const quote = await buildPlayerMarketQuote(data);
  if (!quote.ok) {
    console.error('[MarketState] global market event quote failed:', quote.reason);
    return NextResponse.json(
      { error: 'market_unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  // SERVER_TIME_AUDIT B6: prices are polled every 10 s and must never be
  // served from a shared/browser cache.
  return NextResponse.json(quote.state, { headers: { 'Cache-Control': 'no-store' } });
}
