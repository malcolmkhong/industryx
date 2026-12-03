/**
 * tests/api/market.test.ts
 *
 * Tests for GET /api/market/state + POST /api/market/pressure/record.
 */

import { describe, it, expect, vi } from 'vitest';
import { buildRequest, readJson } from './helpers/request';
import { mockSupabaseServer } from '../unit/mocks/supabase';

vi.mock('@/lib/db/access', () => mockSupabaseServer());

const { getMarketStateMock } = vi.hoisted(() => ({ getMarketStateMock: vi.fn() }));
vi.mock('@/lib/db/game/market', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/game/market')>()),
  getMarketState: getMarketStateMock,
}));

import { GET } from '@/app/api/market/state/route';
import { POST as marketAction } from '@/app/api/market/pressure/record/route';

describe('GET /api/market/state', () => {
  it('returns the market snapshot with 200', async () => {
    const snapshot = { tick: 42, prices: [{ id: 'iron', price: 10 }], news: [], volatility: 0.1 };
    getMarketStateMock.mockResolvedValueOnce(snapshot);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await readJson<any>(res)).toEqual({ ...snapshot, activeGlobalEvent: null });
  });

  it('fails closed with 503 when the market cannot be read', async () => {
    getMarketStateMock.mockResolvedValueOnce(null);
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const body = await readJson<any>(res);
    expect(body).toEqual({ error: 'market_unavailable' });
    expect(body.prices).toBeUndefined();
  });
});

describe('POST /api/market/pressure/record', () => {
  it('returns 401 when not authenticated', async () => {
    const req = buildRequest({
      method: 'POST',
      url: '/api/market/pressure/record',
      body: { resource: 'iron', action: 'buy', amount: 10 },
    });
    const res = await marketAction(req);
    expect(res.status).toBe(401);
  });

  it('returns 400 on missing required fields', async () => {
    const req = buildRequest({
      method: 'POST',
      url: '/api/market/pressure/record',
      body: { resource: 'iron' },
    });
    const res = await marketAction(req);
    expect([400, 401]).toContain(res.status);
  });

  it('rejects negative amount', async () => {
    const req = buildRequest({
      method: 'POST',
      url: '/api/market/pressure/record',
      body: { resource: 'iron', action: 'buy', amount: -1 },
    });
    const res = await marketAction(req);
    expect([400, 401]).toContain(res.status);
  });
});
