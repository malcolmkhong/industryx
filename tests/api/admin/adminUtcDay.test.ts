/**
 * tests/api/admin/adminUtcDay.test.ts
 *
 * SERVER_TIME_AUDIT D5: admin "today" counters start at the current UTC
 * calendar day of the DB clock (now_iso), not host-local midnight, and
 * fail closed (503) when the DB clock cannot be read.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 23:30 UTC on the 14th: in any host TZ east of UTC the local date is
// already the 15th, and the host clock below is drifted to the 15th.
const DB_NOW = '2026-07-14T23:30:00.000Z';
const UTC_DAY_START = '2026-07-14T00:00:00.000Z';

const clock = { fail: false };
const rpc = vi.fn(async (name: string) =>
  name === 'now_iso' && !clock.fail
    ? { data: DB_NOW, error: null }
    : { data: null, error: { message: 'clock down' } },
);
vi.mock('@/lib/db/access', () => ({ getDbClient: () => ({ rpc }) }));
vi.mock('@/lib/auth/admin', () => ({
  verifyAdmin: vi.fn(async () => ({ admin: { id: 'admin-1', email: 'admin@test.com' } })),
  withSecurityHeaders: (res: Response) => res,
}));
vi.mock('@/lib/auth/admin-route-guards', () => ({ requireAdminWrite: vi.fn(async () => null) }));
vi.mock('@/lib/admin/investigations/actions', () => ({ handleInvestigationAction: vi.fn() }));
vi.mock('@/lib/auth/rateLimiter', () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { admin: { maxRequests: 60, windowMs: 60_000, failClosed: false } },
}));
vi.mock('@/lib/db/game/serverGameState', () => ({
  countPlayersTotal: vi.fn(async () => 3),
  countLockedPlayers: vi.fn(async () => 0),
}));
const countActionsSince = vi.fn(async (_since: string) => 7);
const countInvalidActionsSince = vi.fn(async (_since: string) => 1);
vi.mock('@/lib/db/game/playerActions', () => ({
  countActionsSince: (s: string) => countActionsSince(s),
  countInvalidActionsSince: (s: string) => countInvalidActionsSince(s),
  countOnlinePlayers: vi.fn(async () => 2),
}));
const countResolvedSince = vi.fn(async (_since: string) => 4);
vi.mock('@/lib/db/admin/cheatInvestigations', () => ({
  countOpenCheatInvestigations: vi.fn(async () => 0),
  countResolvedSince: (s: string) => countResolvedSince(s),
  listInvestigations: vi.fn(async () => ({ data: [], total: 0 })),
}));

import { GET as statsGET } from '@/app/api/admin/system/stats/route';
import { GET as investigationsGET } from '@/app/api/admin/investigations/route';
import { NextRequest } from 'next/server';

describe('admin "today" uses the DB UTC day (D5)', () => {
  beforeEach(() => {
    clock.fail = false;
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-07-15T05:00:00.000Z')); // drifted host clock
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('system/stats counts actions since 00:00 UTC of the DB day', async () => {
    const res = await statsGET();
    expect(res.status).toBe(200);
    expect(countActionsSince).toHaveBeenCalledWith(UTC_DAY_START);
    expect(countInvalidActionsSince).toHaveBeenCalledWith(UTC_DAY_START);
  });

  it('system/stats fails closed when the DB clock is unavailable', async () => {
    clock.fail = true;
    const res = await statsGET();
    expect(res.status).toBe(503);
    expect(countActionsSince).not.toHaveBeenCalled();
  });

  it('investigations resolved_today counts since 00:00 UTC of the DB day', async () => {
    const res = await investigationsGET(new NextRequest('http://localhost/api/admin/investigations'));
    expect(res.status).toBe(200);
    expect(countResolvedSince).toHaveBeenCalledWith(UTC_DAY_START);
    const body = await res.json();
    expect(body.resolved_today).toBe(4);
  });

  it('investigations fails closed when the DB clock is unavailable', async () => {
    clock.fail = true;
    const res = await investigationsGET(new NextRequest('http://localhost/api/admin/investigations'));
    expect(res.status).toBe(503);
    expect(countResolvedSince).not.toHaveBeenCalled();
  });
});
