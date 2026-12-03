/**
 * tests/api/market/supply/aggregate.test.ts
 *
 * Boundary tests for POST /api/market/supply/aggregate:
 *   - CRON_SECRET bearer auth (fail closed: 503 when unset, 401 otherwise)
 *   - POST-only (no mutating GET export)
 *   - DB / DB-clock unavailability fails closed
 *   - stale projection filter + elapsed durationMs (SERVER_TIME_AUDIT B7)
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DB_NOW = '2026-07-14T12:00:00.000Z';
const SECRET = 'test-aggregate-secret';

const rpc = vi.fn();
const getDbClient = vi.fn();
vi.mock('@/lib/db/access', () => ({
  getDbClient: () => getDbClient(),
  createServiceRoleClient: () => getDbClient(),
  isSupabaseConfigured: () => true,
}));
const pages = vi.fn();
vi.mock('@/lib/db/game/serverGameState', () => ({
  pageServerGameStateFullState: (...a: unknown[]) => pages(...a),
}));

import * as route from '@/app/api/market/supply/aggregate/route';
import { MARKET_SUPPLY_STALE_WINDOW_MS, POST } from '@/app/api/market/supply/aggregate/route';

function cronRequest(token: string | null = SECRET) {
  return new Request('http://localhost/api/market/supply/aggregate', {
    method: 'POST',
    headers: token === null ? {} : { Authorization: `Bearer ${token}` },
  });
}

function row(updatedAt: unknown, iron: number) {
  return { full_state: {}, market_supply: { production: { iron }, actualConsumption: {}, updatedAt } };
}

function upsertCalls() {
  return rpc.mock.calls.filter((c) => c[0] === 'upsert_supply_demand').map((c) => c[1]);
}

describe('POST /api/market/supply/aggregate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('CRON_SECRET', SECRET);
    rpc.mockImplementation(async (name: string) =>
      name === 'now_iso' ? { data: DB_NOW, error: null } : { data: null, error: null },
    );
    getDbClient.mockReturnValue({ rpc });
    pages.mockResolvedValue({ rows: [], hasMore: false });
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('does not export a mutating GET handler (POST only)', () => {
    expect((route as Record<string, unknown>).GET).toBeUndefined();
  });

  it('rejects a request without the cron bearer secret (401) and does not read or write', async () => {
    const res = await POST(cronRequest(null));
    expect(res.status).toBe(401);
    expect(pages).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects a wrong bearer secret (401)', async () => {
    const res = await POST(cronRequest('wrong'));
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('fails closed (503) when CRON_SECRET is not configured', async () => {
    vi.stubEnv('CRON_SECRET', '');
    const res = await POST(cronRequest());
    expect(res.status).toBe(503);
    expect(pages).not.toHaveBeenCalled();
  });

  it('returns 503 when database is not configured', async () => {
    getDbClient.mockReturnValue(null);
    const res = await POST(cronRequest());
    expect(res.status).toBe(503);
  });

  it('fails closed (503) without writing when the DB clock is unavailable', async () => {
    rpc.mockImplementation(async (name: string) =>
      name === 'now_iso' ? { data: null, error: { message: 'down' } } : { data: null, error: null },
    );
    pages.mockResolvedValue({ rows: [row(DB_NOW, 5)], hasMore: false });
    const res = await POST(cronRequest());
    expect(res.status).toBe(503);
    expect(upsertCalls()).toEqual([]);
  });

  it('ignores projections older than the stale window measured on the DB clock', async () => {
    const nowMs = Date.parse(DB_NOW);
    const justFresh = new Date(nowMs - MARKET_SUPPLY_STALE_WINDOW_MS).toISOString();
    const justStale = new Date(nowMs - MARKET_SUPPLY_STALE_WINDOW_MS - 1000).toISOString();
    pages.mockResolvedValue({
      rows: [row(justFresh, 2), row(justStale, 100), row('not-a-date', 50), row(undefined, 7)],
      hasMore: false,
    });

    const res = await POST(cronRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(body.playersScanned).toBe(4);
    expect(body.playersStale).toBe(3);
    expect(upsertCalls()).toEqual([
      expect.objectContaining({ p_resource: 'iron', p_production: 2, p_player_count: 1 }),
    ]);
  });

  it('uses the DB clock, not the host clock, for staleness', async () => {
    vi.useFakeTimers();
    try {
      // Host clock drifted a year ahead; DB clock says the row is fresh.
      vi.setSystemTime(new Date('2027-07-14T12:00:00.000Z'));
      pages.mockResolvedValue({ rows: [row('2026-07-14T11:59:00.000Z', 4)], hasMore: false });
      const body = await (await POST(cronRequest())).json();
      expect(body.playersStale).toBe(0);
      expect(upsertCalls()).toEqual([expect.objectContaining({ p_production: 4 })]);
      // durationMs is an elapsed duration, not an epoch timestamp.
      expect(body.durationMs).toBeGreaterThanOrEqual(0);
      expect(body.durationMs).toBeLessThan(60_000);
    } finally {
      vi.useRealTimers();
    }
  });
});
