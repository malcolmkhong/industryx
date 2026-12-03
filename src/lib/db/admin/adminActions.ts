/**
 * adminActions — Centralized access to the `admin_actions` table.
 *
 * This module is the ONLY place in the codebase that should call
 * `.from('admin_actions')`. All API routes and library code must
 * import query functions from here instead of touching the table directly.
 *
 * Iteration 2 of the Database Centralization migration (2026-06-20).
 * Migrated consumers: src/lib/auth/admin-helpers.ts logAdminAction(),
 * and all admin API routes that call logAdminAction.
 *
 * Conventions (decided in Phase 2 of the audit):
 *   - Async functions return `Promise<boolean>` for ops, `Promise<T | null>` for reads.
 *   - Throw for unexpected database errors.
 *   - Caller handles auth + rate limit + response shaping.
 *
 * Affected files (Iteration 2):
 *   - src/lib/db/adminActions.ts            (NEW)
 *   - src/lib/auth/admin-helpers.ts         (re-routes logAdminAction here)
 */

import { createClient } from '@/lib/db/access';;
import type { Database } from '@/lib/db/types';
import { asFullState } from '@/lib/db/game/serverGameStatePayload';

// Type aliases from the generated Supabase types.
type AdminActionInsert = Database['public']['Tables']['admin_actions']['Insert'];
type AdminActionRow = Database['public']['Tables']['admin_actions']['Row'];

/**
 * Narrow shape for the logAdminAction() parameters used by routes.
 * Mirrors the public interface of the old auth-helpers.ts logAdminAction.
 */
export interface LogAdminActionParams {
  adminId: string;
  actionType: string;
  targetUserId?: string;
  details?: Record<string, unknown>;
}

/**
 * Thrown when an admin audit row cannot be written. Admin mutations MUST
 * NOT report success without an audit trail (RULES: privileged actions
 * require audit logging + fail-closed errors), so this propagates to the
 * route, whose error handling turns it into a non-success response.
 */
export class AdminAuditLogError extends Error {
  readonly code = 'ADMIN_AUDIT_LOG_FAILED' as const;
  readonly actionType: string;

  constructor(actionType: string, cause?: unknown) {
    super(`Admin audit log write failed for "${actionType}"`);
    this.name = 'AdminAuditLogError';
    this.actionType = actionType;
    if (cause !== undefined) {
      (this as { cause?: unknown }).cause = cause;
    }
  }
}

export function isAdminAuditLogError(err: unknown): err is AdminAuditLogError {
  return err instanceof AdminAuditLogError;
}

/**
 * Insert a row into admin_actions for audit logging. Used by all
 * admin mutation routes.
 *
 *   - Defaults targetUserId to null when not provided.
 *   - Defaults details to {} when not provided.
 *   - Fails closed: throws `AdminAuditLogError` when the insert fails or
 *     the client cannot be created, so callers never report success for
 *     an unaudited admin mutation.
 */
export async function logAdminAction(params: LogAdminActionParams): Promise<void> {
  let error: { message: string } | null;
  try {
    const supabase = await createClient();
    const result = await supabase.from('admin_actions').insert({
          admin_user_id: params.adminId,
          target_user_id: params.targetUserId ?? null,
          action_type: params.actionType,
          details: asFullState(params.details ?? {}),
        } satisfies AdminActionInsert);
    error = result.error;
  } catch (err) {
    console.error(
      '[AdminActions] Failed to log admin action:',
      params.actionType,
      'by',
      params.adminId,
      err
    );
    throw new AdminAuditLogError(params.actionType, err);
  }

  if (error) {
    console.error('[AdminActions] Failed to log admin action:', params.actionType, error.message);
    throw new AdminAuditLogError(params.actionType, error);
  }
}

/**
 * List recent admin actions. Used by the audit page. Returns empty
 * array on error.
 */
export async function listAdminActions(
  limit = 50
): Promise<AdminActionRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from('admin_actions')
    .select(
      'id,admin_user_id,action_type,target_id,target_user_id,details,payload,ip_address,created_at',
    )
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    console.error('[AdminActions] Error listing actions:', error.message);
    return [];
  }
  return (data ?? []) as AdminActionRow[];
}
// ============================================
// Iteration 8 — admin-actions filters
// ============================================

export interface ListAdminActionsFilters {
  adminUserId?: string;
  targetUserId?: string;
  actionType?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface ListAdminActionsResult {
  actions: AdminActionRow[];
  total: number;
}

/**
 * Filtered, paginated admin-actions query. Returns the row list and the
 * total count for pagination metadata.
 *
 * Replaces the inline supabase query in src/app/api/admin/audit/admin-actions/route.ts.
 */
export async function listAdminActionsWithFilters(
  page: number,
  limit: number,
  filters: ListAdminActionsFilters,
): Promise<ListAdminActionsResult> {
  const supabase = await createClient();
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  let query = supabase
    .from('admin_actions')
    .select('*', { count: 'exact' })
    .range(from, to)
    .order('created_at', { ascending: false });

  if (filters.adminUserId) query = query.eq('admin_user_id', filters.adminUserId);
  if (filters.targetUserId) query = query.eq('target_user_id', filters.targetUserId);
  if (filters.actionType) query = query.eq('action_type', filters.actionType);
  if (filters.dateFrom) query = query.gte('created_at', filters.dateFrom);
  if (filters.dateTo) query = query.lte('created_at', filters.dateTo);

  const { data, count, error } = await query;
  if (error) {
    console.error('[AdminActions] Error listing actions (filtered):', error.message);
    return { actions: [], total: 0 };
  }
  return { actions: (data ?? []) as AdminActionRow[], total: count ?? 0 };
}
// ============================================
// Iteration 8 — admin_actions resource-audit insert (target_id + payload)
// ============================================

export interface LogAdminActionResourceParams {
  adminId: string;
  actionType: string;
  targetId: string;
  payload?: Record<string, unknown>;
  ipAddress?: string | null;
}

/**
 * Insert an admin_actions row for resource-mutation audit logs (e.g.
 * market.create_resource, market.update_resource). Distinct from
 * `logAdminAction` because the schema uses `target_id` (string) instead
 * of `target_user_id` (uuid) for non-user resources.
 *
 * Fails closed like `logAdminAction`: throws `AdminAuditLogError`.
 */
export async function logAdminActionResource(
  params: LogAdminActionResourceParams,
): Promise<void> {
  let error: { message: string } | null;
  try {
    const supabase = await createClient();
    const result = await supabase.from('admin_actions').insert({
      admin_user_id: params.adminId,
      action_type: params.actionType,
      target_id: params.targetId,
      payload: asFullState(params.payload ?? {}),
      ip_address: params.ipAddress ?? null,
    });
    error = result.error;
  } catch (err) {
    console.error('[AdminActions] Resource audit insert failed:', params.actionType, err);
    throw new AdminAuditLogError(params.actionType, err);
  }
  if (error) {
    console.error('[AdminActions] Resource audit insert failed:', params.actionType, error.message);
    throw new AdminAuditLogError(params.actionType, error);
  }
}
