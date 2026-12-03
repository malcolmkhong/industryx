/**
 * tests/api/admin/investigationsLockNoLeak.test.ts
 *
 * Admin lock-account failures must return a generic message: raw database
 * error text (constraint names, SQL detail) stays in the server log.
 */

import { describe, it, expect, vi } from 'vitest';

const RAW_DB_ERROR = 'permission denied for function lock_cheater_account (SQLSTATE 42501)';

vi.mock('@/lib/db/access', () => ({
  getDbClient: () => ({
    rpc: async () => ({ data: null, error: { message: RAW_DB_ERROR } }),
  }),
}));

vi.mock('@/lib/auth/admin-helpers', () => ({
  logAdminAction: vi.fn(async () => {}),
  isAdminAuditLogError: () => false,
  adminAuditFailureResponse: () => new Response(null, { status: 500 }),
}));

import { handleInvestigationAction } from '@/lib/admin/investigations/actions';
import type { AdminUser } from '@/lib/auth/admin';

describe('investigations lock-account error response', () => {
  it('does not leak the raw database error text', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await handleInvestigationAction(
      { id: 'admin-1', email: 'a@example.com' } as AdminUser,
      { action: 'lock-account', userId: 'user-1', reason: 'cheating' },
    );
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain('SQLSTATE');
    expect(text).not.toContain('lock_cheater_account');
    // Detail is still logged server-side for operators.
    expect(errorSpy.mock.calls.flat().join(' ')).toContain('SQLSTATE');
    errorSpy.mockRestore();
  });
});
