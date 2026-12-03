/**
 * Admin helper utilities for game admin API routes.
 * Provides role checking and audit logging functions.
 *
 * Iteration 2 of the Database Centralization migration (2026-06-20):
 *   - getAdminRole() now delegates to `@/lib/db/admin/admins` (getAdminRoleByUserId).
 *   - logAdminAction() now delegates to `@/lib/db/admin/adminActions`.
 *   - canWrite() and hasRole() are pure functions, unchanged.
 */

import { NextResponse } from "next/server";
import type { AdminUser } from "@/lib/auth/admin";
import { getAdminRoleByUserId } from "@/lib/db/admin/admins";
import {
  logAdminAction,
  AdminAuditLogError,
  isAdminAuditLogError,
} from "@/lib/db/admin/adminActions";

/**
 * Get the role of an admin user from the admin_users table.
 * Admin identity comes ONLY from the admin_users table (fail closed):
 *   - If admin_users row has a role → return it
 *   - Else → return "viewer" (default for safety)
 */
export async function getAdminRole(admin: AdminUser): Promise<string> {
  const role = await getAdminRoleByUserId(admin.id);
  if (role) {
    return role;
  }

  // Default to viewer for safety
  return "viewer";
}

/**
 * Check if an admin has permission to perform write operations.
 * Viewers cannot lock/unlock, resolve investigations, etc.
 */
export function canWrite(role: string): boolean {
  return role === "admin" || role === "super_admin";
}

/**
 * Check if an admin has a specific role or higher.
 * Role hierarchy: super_admin > admin > viewer
 */
export function hasRole(role: string, required: 'viewer' | 'admin' | 'super_admin'): boolean {
  const hierarchy: Record<string, number> = {
    viewer: 1,
    admin: 2,
    super_admin: 3,
  };
  return (hierarchy[role] ?? 0) >= (hierarchy[required] ?? 0);
}

/**
 * Non-success response for an admin mutation whose audit row could not be
 * written. The mutation may already be applied, so the response says so;
 * it never reports success. The DB error is logged server-side only.
 */
export function adminAuditFailureResponse(err: AdminAuditLogError): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error: "Audit log write failed — action not confirmed",
      code: err.code,
      actionType: err.actionType,
    },
    { status: 500 },
  );
}

/**
 * Run an audit write; return null on success or the non-success response
 * when the audit row could not be written. For routes without a
 * surrounding try/catch. Non-audit errors are rethrown.
 */
export async function auditOrFailure(
  write: () => Promise<void>,
): Promise<NextResponse | null> {
  try {
    await write();
    return null;
  } catch (err) {
    if (isAdminAuditLogError(err)) return adminAuditFailureResponse(err);
    throw err;
  }
}

// Re-export logAdminAction from @/lib/db/admin/adminActions so existing
// imports `import { logAdminAction } from '@/lib/auth/admin-helpers'`
// continue to work unchanged.
export { logAdminAction, AdminAuditLogError, isAdminAuditLogError };
