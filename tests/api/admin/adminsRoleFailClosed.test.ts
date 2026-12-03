/**
 * tests/api/admin/adminsRoleFailClosed.test.ts
 *
 * The "last super admin cannot demote self" guard must fail closed:
 * a database error while counting super admins must never be read as
 * "zero admins" nor allow the demotion to proceed.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { buildRequest, buildContext, readJson } from '../helpers/request';

const mocks = vi.hoisted(() => ({
  countResult: { count: null as number | null, error: null as { message: string } | null },
  updateAdminRole: vi.fn(async () => true),
}));

vi.mock('@/lib/db/access', () => ({
  createClient: async () => ({
    from: () => ({
      select: () => ({
        eq: async () => mocks.countResult,
      }),
    }),
  }),
  getDbClient: () => null,
}));

vi.mock('@/lib/auth/admin', () => ({
  verifyAdmin: async () => ({ admin: { id: 'self-user' } }),
  withSecurityHeaders: (res: Response) => res,
  clearAdminCache: () => {},
}));

vi.mock('@/lib/auth/admin-helpers', () => ({
  getAdminRole: async () => 'super_admin',
  hasRole: () => true,
  logAdminAction: async () => {},
  isAdminAuditLogError: () => false,
  adminAuditFailureResponse: () => new Response(null, { status: 500 }),
}));

vi.mock('@/lib/db/admin/admins', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/admin/admins')>();
  return {
    ...actual,
    isAdminsAvailable: () => true,
    getAdminById: async () => ({ id: 'rec-1', user_id: 'self-user', role: 'super_admin' }),
    updateAdminRole: mocks.updateAdminRole,
  };
});

import { PUT } from '@/app/api/admin/users/admins/[id]/role/route';
import { countAdminsByRole, AdminCountUnavailableError } from '@/lib/db/admin/admins';

function demoteSelf() {
  return PUT(
    buildRequest({ method: 'PUT', url: '/api/admin/users/admins/rec-1/role', body: { role: 'admin' } }),
    buildContext({ id: 'rec-1' }),
  );
}

describe('countAdminsByRole fails closed', () => {
  beforeEach(() => {
    mocks.updateAdminRole.mockClear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('throws on a database error instead of returning 0', async () => {
    mocks.countResult = { count: null, error: { message: 'connection reset' } };
    await expect(countAdminsByRole('super_admin')).rejects.toBeInstanceOf(AdminCountUnavailableError);
  });

  it('throws when the count is missing', async () => {
    mocks.countResult = { count: null, error: null };
    await expect(countAdminsByRole('super_admin')).rejects.toBeInstanceOf(AdminCountUnavailableError);
  });

  it('returns the count on success', async () => {
    mocks.countResult = { count: 3, error: null };
    await expect(countAdminsByRole('super_admin')).resolves.toBe(3);
  });

  it('refuses self-demotion with 503 when the count is unavailable', async () => {
    mocks.countResult = { count: null, error: { message: 'secret internal detail' } };
    const res = await demoteSelf();
    expect(res.status).toBe(503);
    const body = await readJson<{ message?: string }>(res);
    expect(JSON.stringify(body)).not.toContain('secret internal detail');
    expect(mocks.updateAdminRole).not.toHaveBeenCalled();
  });

  it('refuses self-demotion of the last super admin', async () => {
    mocks.countResult = { count: 1, error: null };
    const res = await demoteSelf();
    expect(res.status).toBe(403);
    expect(mocks.updateAdminRole).not.toHaveBeenCalled();
  });

  it('allows self-demotion when another super admin exists', async () => {
    mocks.countResult = { count: 2, error: null };
    const res = await demoteSelf();
    expect(res.status).toBe(200);
    expect(mocks.updateAdminRole).toHaveBeenCalledOnce();
  });
});
