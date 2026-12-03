/**
 * tickValidation — persistence for the validate-ticks anti-cheat cron.
 *
 * Backed by migration 20261202214739_096_tick_validation_runtime.sql:
 *   - cron_run_leases            + try_acquire_cron_lease / release_cron_lease
 *   - tick_validation_baselines  + get_tick_validation_baselines /
 *                                  record_tick_validation_baselines
 *
 * Every helper degrades safely when the migration is not applied yet
 * (RPC missing => error): the lease reports `unavailable` (caller skips the
 * whole run) and baselines load as `null` (caller skips the money bound
 * check). Neither path can produce a cheat flag.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type CronLeaseResult = 'acquired' | 'held' | 'unavailable';

export interface TickValidationBaseline {
  userId: string;
  money: number;
  validatedAt: string;
}

export interface TickValidationBaselineUpdate {
  user_id: string;
  money: number;
  game_tick: number;
}

/**
 * Atomically claim a run-level lease for a cron job. `held` means another
 * run owns an unexpired lease; `unavailable` means the RPC failed or does
 * not exist (migration not applied) — callers must skip the run.
 */
export async function tryAcquireCronLease(
  supabase: SupabaseClient,
  jobName: string,
  holder: string,
  ttlSeconds: number,
): Promise<CronLeaseResult> {
  const { data, error } = await supabase.rpc('try_acquire_cron_lease', {
    p_job_name: jobName,
    p_holder: holder,
    p_ttl_seconds: ttlSeconds,
  });
  if (error) {
    console.warn(`[tickValidation] try_acquire_cron_lease failed: ${error.message ?? 'unknown'}`);
    return 'unavailable';
  }
  if (data === true) return 'acquired';
  if (data === false) return 'held';
  console.warn('[tickValidation] try_acquire_cron_lease returned a non-boolean');
  return 'unavailable';
}

/** Release a lease held by `holder`. Errors are logged; the TTL bounds it. */
export async function releaseCronLease(
  supabase: SupabaseClient,
  jobName: string,
  holder: string,
): Promise<void> {
  const { error } = await supabase.rpc('release_cron_lease', {
    p_job_name: jobName,
    p_holder: holder,
  });
  if (error) {
    console.warn(`[tickValidation] release_cron_lease failed: ${error.message ?? 'unknown'}`);
  }
}

function parseBaselineRow(row: unknown): TickValidationBaseline | null {
  if (typeof row !== 'object' || row === null) return null;
  const r = row as Record<string, unknown>;
  const money = typeof r.money === 'string' ? Number(r.money) : r.money;
  if (
    typeof r.user_id !== 'string' ||
    typeof money !== 'number' ||
    !Number.isFinite(money) ||
    money < 0 ||
    typeof r.validated_at !== 'string' ||
    !Number.isFinite(Date.parse(r.validated_at))
  ) {
    return null;
  }
  return { userId: r.user_id, money, validatedAt: r.validated_at };
}

/**
 * Load the last validated money snapshot for each user. Returns `null` when
 * the baselines cannot be read (e.g. migration not applied); invalid rows
 * are dropped so that player is treated as having no baseline.
 */
export async function loadTickValidationBaselines(
  supabase: SupabaseClient,
  userIds: string[],
): Promise<Map<string, TickValidationBaseline> | null> {
  if (userIds.length === 0) return new Map();
  const { data, error } = await supabase.rpc('get_tick_validation_baselines', {
    p_user_ids: userIds,
  });
  if (error || !Array.isArray(data)) {
    console.warn(
      `[tickValidation] get_tick_validation_baselines unavailable: ${error?.message ?? 'non-array result'}`,
    );
    return null;
  }
  const baselines = new Map<string, TickValidationBaseline>();
  for (const row of data) {
    const parsed = parseBaselineRow(row);
    if (parsed) baselines.set(parsed.userId, parsed);
  }
  return baselines;
}

/**
 * Persist new baselines. The RPC stamps `validated_at` with the DB clock.
 * Returns false on failure (logged); the next run keeps the old baselines.
 */
export async function recordTickValidationBaselines(
  supabase: SupabaseClient,
  rows: TickValidationBaselineUpdate[],
): Promise<boolean> {
  if (rows.length === 0) return true;
  const { error } = await supabase.rpc('record_tick_validation_baselines', {
    p_rows: rows,
  });
  if (error) {
    console.warn(
      `[tickValidation] record_tick_validation_baselines failed: ${error.message ?? 'unknown'}`,
    );
    return false;
  }
  return true;
}
