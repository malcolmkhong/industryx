/**
 * tests/api/market/tick.test.ts
 *
 * Boundary tests for POST /api/market/tick.
 * T5: the route requires `Authorization: Bearer <CRON_SECRET>`.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mockSupabaseServer } from '../../unit/mocks/supabase';

vi.mock('@/lib/db/access', () => mockSupabaseServer());

const SECRET = 'test-cron-secret-value';

function tickRequest(authorization?: string): Request {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers.Authorization = authorization;
  return new Request('http://localhost/api/market/tick', { method: 'POST', headers });
}

describe('POST /api/market/tick', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CRON_SECRET', SECRET);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.doUnmock('@/lib/db/access');
    vi.doUnmock('@/lib/game/config/server/configLoader.server');
    vi.doUnmock('@/lib/db/game/market');
    vi.doUnmock('@/lib/game/config/balance/balanceConfig');
    vi.unstubAllGlobals();
  });

  const NOW_ISO = '2026-07-14T12:00:00.000Z';
  const marketState = {
    tick: 3,
    prices: [{ resource: 'iron', currentPrice: 10, basePrice: 10, trend: 'stable', volume: 0 }],
    volatility: 0,
    circuit_breakers: {},
  };

  /** rpc mock: now_iso returns the DB clock, apply_market_tick returns a summary. */
  function makeRpc() {
    return vi.fn(async (fn: string) =>
      fn === 'now_iso'
        ? { data: NOW_ISO, error: null }
        : { data: [{ tick_number: 4 }], error: null },
    );
  }

  async function loadRoute(dbClient: unknown, state: unknown = marketState) {
    vi.resetModules();
    vi.doMock('@/lib/db/access', () => ({
      createServiceRoleClient: () => dbClient,
      // BUG-077: canonical boundary names mirror the legacy alias.
      getDbClient: () => dbClient,
      requireDbClient: () => ({ from: vi.fn() }),
      isDbClientConfigured: vi.fn(() => true),
      createClient: async () => dbClient,
      isServiceRoleConfigured: () => dbClient !== null,
      isSupabaseConfigured: () => dbClient !== null,
    }));
    vi.doMock('@/lib/game/config/server/configLoader.server', () => ({
      ensureConfigLoaded: vi.fn(async () => ({ ok: true })),
    }));
    vi.doMock('@/lib/game/config/balance/balanceConfig', () => ({
      getBalance: () => ({
        market: {
          breakerCooldown: 3, pressureFactor: 0.01, minPrice: 0.01, maxPrice: 1e6,
          spikeCap: 0.4, eventThreshold: 0.05, soldOutEscapeTicks: 10,
          volatilityDecay: 0.9, supplyDemandScale: 0.1,
        },
      }),
    }));
    vi.doMock('@/lib/db/game/market', () => ({
      getMarketStateFull: vi.fn(async () => state),
      getGlobalMarketEventRuntime: vi.fn(async () => ({
        scheduleRow: {
          id: 'global', check_interval_seconds: 1800, trigger_chance: 0.2,
          max_active_events: 1, cooldown_seconds: 1800,
        },
        templateRows: [],
      })),
      getAllPlayerPressure: vi.fn(async () => []),
      getAllSupplyDemand: vi.fn(async () => []),
      updateMarketNews: vi.fn(async () => undefined),
    }));
    return import('@/app/api/market/tick/route');
  }

  it('returns 401 without an Authorization header and does not touch the DB', async () => {
    const rpc = vi.fn();
    const { POST } = await loadRoute({ rpc });
    const res = await POST(tickRequest());
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('returns 401 with a wrong secret', async () => {
    const rpc = vi.fn();
    const { POST } = await loadRoute({ rpc });
    const res = await POST(tickRequest('Bearer not-the-secret'));
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('returns 401 for a non-Bearer scheme carrying the secret', async () => {
    const rpc = vi.fn();
    const { POST } = await loadRoute({ rpc });
    const res = await POST(tickRequest(`Basic ${SECRET}`));
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('fails closed with 503 when CRON_SECRET is not configured', async () => {
    vi.stubEnv('CRON_SECRET', '');
    const rpc = vi.fn();
    const { POST } = await loadRoute({ rpc });
    const res = await POST(tickRequest('Bearer '));
    expect(res.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('returns 503 when database is not configured (authorized request)', async () => {
    const { POST } = await loadRoute(null);
    const res = await POST(tickRequest(`Bearer ${SECRET}`));
    expect(res.status).toBe(503);
  });

  it('runs the tick with the correct secret', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rpc = makeRpc();
    const { POST } = await loadRoute({ rpc });
    const res = await POST(tickRequest(`Bearer ${SECRET}`));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.tick).toBe(4);
    expect(rpc).toHaveBeenCalledWith('apply_market_tick', expect.objectContaining({ p_tick: 4 }));
  });

  it('sends the 8-arg apply_market_tick payload with global event fields (T6)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const rpc = makeRpc();
    const { POST } = await loadRoute({ rpc });
    await POST(tickRequest(`Bearer ${SECRET}`));
    const call = rpc.mock.calls.find((c) => c[0] === 'apply_market_tick') as unknown as [string, Record<string, unknown>];
    expect(Object.keys(call[1]).sort()).toEqual([
      'p_active_global_event', 'p_breakers', 'p_events', 'p_global_event_cooldown_until',
      'p_global_event_next_check_at', 'p_prices', 'p_tick', 'p_volatility',
    ]);
    expect(call[1].p_active_global_event).toBeNull();
    // No templates => no event; next check is DB now + 1800s.
    expect(call[1].p_global_event_next_check_at).toBe('2026-07-14T12:30:00.000Z');
  });

  it('returns 503 and does not tick when the market state read fails (A12)', async () => {
    const rpc = makeRpc();
    const { POST } = await loadRoute({ rpc }, null);
    const res = await POST(tickRequest(`Bearer ${SECRET}`));
    expect(res.status).toBe(503);
    expect(rpc).not.toHaveBeenCalledWith('apply_market_tick', expect.anything());
  });

  it('returns 503 and does not tick when the DB clock is unavailable', async () => {
    const rpc = vi.fn(async (fn: string) =>
      fn === 'now_iso'
        ? { data: null, error: { message: 'down' } }
        : { data: [{ tick_number: 4 }], error: null },
    );
    const { POST } = await loadRoute({ rpc });
    const res = await POST(tickRequest(`Bearer ${SECRET}`));
    expect(res.status).toBe(503);
    expect(rpc).not.toHaveBeenCalledWith('apply_market_tick', expect.anything());
  });
});
