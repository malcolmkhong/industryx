-- Migration 098: Revoke public EXECUTE on SECURITY DEFINER / data-mutating functions
--
-- Problem
--   Several public.* functions were executable by PUBLIC, anon and authenticated
--   (mostly via the Supabase default privileges on schema public, which grant
--   EXECUTE on every new function to anon/authenticated/service_role). Anyone
--   holding the public anon key could call them through PostgREST
--   (/rest/v1/rpc/<name>). Several are SECURITY DEFINER and mutate data, some
--   with a caller-supplied user id that is never checked against auth.uid().
--
-- Scope
--   Privileges only. No function bodies, tables, policies or data change.
--   Every application caller of the affected functions uses the service-role
--   client (getDbClient() from @/lib/db/access), pg_cron (runs as postgres),
--   another SECURITY DEFINER function (runs as owner), or a trigger.
--
-- Trigger functions
--   EXECUTE on a trigger function is checked by CREATE TRIGGER (the creator
--   must hold it), not when the trigger fires. Revoking EXECUTE from
--   anon/authenticated therefore does not stop the existing triggers. The same
--   holds for event trigger functions (CREATE EVENT TRIGGER is superuser-only).
--
-- Intentionally unchanged
--   public.is_game_admin(): referenced by RLS policies on roles {public} and
--   {authenticated} (game_config_*, admin_users, storage.objects chat images)
--   and called by src/proxy.ts with the cookie-aware anon/authenticated client.
--   Policy expressions are evaluated with the querying role's privileges, so
--   revoking EXECUTE would turn those policy checks into permission errors.
--   It only reads admin_users for auth.uid(), so exposing it is safe.
--
-- Idempotent: REVOKE/GRANT are no-ops when already in the target state.
-- Revert: docs/db-backups/function-acl-revert-20261203.sql

-- ─── SECURITY DEFINER, data-mutating, no repo caller ─────────────────────────

-- _rt3(uuid): debug/test artifact (not defined in any migration, no caller in
-- src/, cloudflare/, tests/). Inserts a fake server_game_state row for ANY
-- caller-supplied user id. Locked to the owner only; candidate for DROP in a
-- separately approved migration.
REVOKE EXECUTE ON FUNCTION public._rt3(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ─── Trigger / event-trigger functions (never meant to be RPC) ───────────────

-- Trigger on server_game_state: flips profiles.progress_lifecycle to 'active'.
REVOKE EXECUTE ON FUNCTION public.activate_progress_lifecycle_after_initial_state() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.activate_progress_lifecycle_after_initial_state() TO service_role;

-- Trigger on server_game_state: guards first-state creation.
REVOKE EXECUTE ON FUNCTION public.guard_initial_server_game_state_write() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.guard_initial_server_game_state_write() TO service_role;

-- Trigger on auth.users (on_auth_user_created): creates the profiles row.
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.handle_new_user() TO service_role;

-- Event trigger function (ensure_rls): auto-enables RLS on new public tables.
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.rls_auto_enable() TO service_role;

-- ─── Service-role-only RPCs ──────────────────────────────────────────────────

-- audit_orphan_bindings(): diagnostic report over auth.users / profiles /
-- device_bindings / guest_identities. Leaks user-population counts. No app
-- caller; ops/service-role use only.
REVOKE EXECUTE ON FUNCTION public.audit_orphan_bindings() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.audit_orphan_bindings() TO service_role;

-- check_rate_limit(...): upserts rate_limits counters for an arbitrary
-- identifier. Called only by src/lib/db/shared/rateLimits.ts via getDbClient()
-- (service role). Public access would let anyone exhaust another user's or
-- IP's rate-limit window.
REVOKE EXECUTE ON FUNCTION public.check_rate_limit(text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.check_rate_limit(text, text, integer, integer) TO service_role;

-- cleanup_rate_limits(interval): deletes rate_limits rows. Called by pg_cron
-- job 'cleanup-rate-limits' (runs as postgres). Public access lets anyone
-- reset all rate-limit windows (p_older_than => '0').
REVOKE EXECUTE ON FUNCTION public.cleanup_rate_limits(interval) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.cleanup_rate_limits(interval) TO service_role;

-- clear_supply_demand(): TRUNCATE market_supply_demand. No app caller.
-- Public access lets anyone wipe global market supply/demand.
REVOKE EXECUTE ON FUNCTION public.clear_supply_demand() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.clear_supply_demand() TO service_role;

-- expire_stale_pending_operations(): marks pending_link_operations expired.
-- Maintenance helper; no anon/authenticated caller.
REVOKE EXECUTE ON FUNCTION public.expire_stale_pending_operations() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.expire_stale_pending_operations() TO service_role;

-- get_capacity_status(): reads auth.users / guest_identities / waitlist /
-- activity counts. Called by src/lib/db/infra/capacity.ts via getDbClient()
-- (service role); /api/platform/capacity/status exposes the public subset.
-- Also called inside submit_waitlist(), which runs as owner (unaffected).
REVOKE EXECUTE ON FUNCTION public.get_capacity_status() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.get_capacity_status() TO service_role;

-- submit_waitlist(text,text,text): inserts waitlist_entries + support_tickets
-- + support_messages. Called only by /api/platform/waitlist via getDbClient()
-- (service role). Direct anon RPC would bypass that route and allow ticket
-- spam.
REVOKE EXECUTE ON FUNCTION public.submit_waitlist(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.submit_waitlist(text, text, text) TO service_role;

-- upsert_user_streak(uuid,...): writes user_streaks for an arbitrary,
-- unchecked p_user_id (no auth.uid() check). Called only by
-- src/lib/db/game/dailyRewards.ts via getDbClient() (service role) from the
-- server-authoritative daily reward handler.
REVOKE EXECUTE ON FUNCTION public.upsert_user_streak(uuid, integer, integer, integer, date) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.upsert_user_streak(uuid, integer, integer, integer, date) TO service_role;

-- ─── SECURITY INVOKER, data-mutating ─────────────────────────────────────────

-- cleanup_stale_sessions(): deletes offline player_sessions older than 24h.
-- Maintenance helper with no app caller; not an RPC for clients.
REVOKE EXECUTE ON FUNCTION public.cleanup_stale_sessions() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.cleanup_stale_sessions() TO service_role;

-- ─── Legacy apply_market_tick overload (already revoked manually on live) ────

-- Keeps the repo in sync with the manual revoke applied before this migration.
-- Guarded so environments without the legacy overload do not fail.
DO $$
BEGIN
  IF to_regprocedure('public.apply_market_tick(bigint,jsonb,real,jsonb,jsonb)') IS NOT NULL THEN
    REVOKE EXECUTE ON FUNCTION public.apply_market_tick(bigint, jsonb, real, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
    GRANT  EXECUTE ON FUNCTION public.apply_market_tick(bigint, jsonb, real, jsonb, jsonb) TO service_role;
  END IF;
END
$$;

-- ─── Default privileges (report only, unchanged) ─────────────────────────────
-- pg_default_acl for roles postgres and supabase_admin in schema public grants
-- EXECUTE on new functions to anon, authenticated and service_role. Any new
-- function therefore needs explicit REVOKE ... FROM PUBLIC, anon, authenticated
-- in its migration. Changing the defaults is left for a separate decision.
