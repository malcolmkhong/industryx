/**
 * tests/api/cron/validate-ticks.test.ts
 *
 * Boundary tests for POST /api/platform/cron/validate-ticks.
 * Auth uses requireCronSecret: 503 when CRON_SECRET is unset, 401 otherwise.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildRequest } from '../helpers/request';
import { mockSupabaseServer } from '../../unit/mocks/supabase';

vi.mock('@/lib/db/access', () => mockSupabaseServer());
vi.mock('@/lib/auth/rateLimiter', () => ({
  checkRateLimit: vi.fn().mockResolvedValue(null),
  RATE_LIMITS: { sync: { limit: 1, windowMs: 60000, failClosed: true } },
}));

import { POST } from '@/app/api/platform/cron/validate-ticks/route';

describe('POST /api/platform/cron/validate-ticks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Set CRON_SECRET so auth check passes
    process.env.CRON_SECRET = 'test-cron-secret';
  });

  it('fails closed with 503 when CRON_SECRET is not configured', async () => {
    delete process.env.CRON_SECRET;
    const req = buildRequest({
      method: 'POST',
      url: '/api/platform/cron/validate-ticks',
      headers: { authorization: 'Bearer anything' },
    });
    const res = await POST(req);
    expect(res.status).toBe(503);
  });

  it('returns 401 when the authorization header is missing', async () => {
    const req = buildRequest({ method: 'POST', url: '/api/platform/cron/validate-ticks' });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it('returns 401 for a non-Bearer scheme carrying the secret', async () => {
    const req = buildRequest({
      method: 'POST',
      url: '/api/platform/cron/validate-ticks',
      headers: { authorization: `Basic ${process.env.CRON_SECRET}` },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });

  it('returns 401 when authorization header is wrong', async () => {
    const req = buildRequest({
      method: 'POST',
      url: '/api/platform/cron/validate-ticks',
      headers: { authorization: 'Bearer wrong-secret' },
    });
    const res = await POST(req);
    expect(res.status).toBe(401);
  });
});
