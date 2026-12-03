-- Migration 099: Function hardening follow-ups to 098
--
-- Scope: privileges, function configuration and one debug-function drop.
-- No tables, columns, policies or data change. Function bodies are unchanged
-- except is_game_admin() (hardcoded UUID removed, see section 4).
--
-- Before-state backup: docs/db-backups/function-hardening-before-20261203.json
--                      docs/db-backups/function-hardening-before-20261203.sql
-- Revert:              docs/db-backups/function-hardening-revert-20261203.sql
--
-- ═══ ARCHITECTURE NOTE — function privileges ════════════════════════════════
-- From this migration on, a NEW function created by role postgres in schema
-- public is executable only by its owner (postgres) and service_role. anon and
-- authenticated get nothing by default, and PUBLIC gets nothing either.
--
-- Every migration that creates a function MUST therefore state its grants
-- explicitly, e.g.
--     REVOKE EXECUTE ON FUNCTION public.fn(args) FROM PUBLIC, anon, authenticated;
--     GRANT  EXECUTE ON FUNCTION public.fn(args) TO service_role;
-- and, only when browser/cookie clients or RLS policies really need it,
--     GRANT  EXECUTE ON FUNCTION public.fn(args) TO authenticated;  -- (and/or anon)
-- Functions referenced from RLS policies are evaluated with the querying
-- role's privileges, so they need an explicit GRANT to that role.
-- SECURITY DEFINER functions MUST also declare
--     SET search_path = public, pg_temp
-- (add extensions / auth only when the body needs unqualified names there).
-- Existing functions keep their current ACLs; nothing here re-grants or
-- revokes on existing objects except is_game_admin() (unchanged grants).
-- ════════════════════════════════════════════════════════════════════════════

-- ─── 1. Default privileges for new functions ────────────────────────────────
--
-- Before: pg_default_acl (postgres, public, functions) =
--   {postgres=X, anon=X, authenticated=X, service_role=X}
-- plus the built-in global default that grants EXECUTE to PUBLIC.
--
-- A per-schema REVOKE ... FROM PUBLIC is a no-op (per-schema default
-- privileges can only add to the global defaults), so PUBLIC is removed at
-- the global level for role postgres, and re-added per schema where postgres
-- may create functions that other roles rely on (extensions, storage), so
-- their behaviour is unchanged. Net effect: only schema public (and any new
-- schema postgres creates) loses default EXECUTE for PUBLIC/anon/authenticated.
--
-- Already-existing functions the app needs anon/authenticated to call keep
-- their explicit grants (proacl entries anon=X/postgres, authenticated=X/postgres):
--   is_game_admin()             RLS policies {public}/{authenticated}, src/proxy.ts (cookie client)
--   now_iso()                   time helper
--   get_leaderboard(int,uuid)   leaderboard reads
--   get_user_rank(uuid)         leaderboard reads
--   validate_research_prereqs(text,text[])
--   trigger functions (EXECUTE is checked at CREATE TRIGGER, not on fire)
-- All other src/ .rpc() callers use the service-role client (getDbClient /
-- requireDbClient), which keeps EXECUTE via the service_role default entry.
--
-- supabase_admin's default privileges in public (also anon/authenticated
-- EXECUTE) are NOT changed: the migration role (postgres) is not a member of
-- supabase_admin and is not permitted to alter them. App migrations run as
-- postgres, so they are governed by the postgres defaults changed here.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA extensions
  GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA storage
  GRANT EXECUTE ON FUNCTIONS TO PUBLIC;

-- ─── 2. Fixed search_path on SECURITY DEFINER functions ─────────────────────
--
-- These SECURITY DEFINER functions had no proconfig search_path (or only
-- 'public', which still lets pg_temp shadow relations). Bodies were checked:
-- they reference unqualified objects only in public, qualified auth.* objects
-- (auth.users, auth.uid(), auth.role()) and pg_catalog built-ins, so
-- 'public, pg_temp' resolves everything identically. Bodies are unchanged.
-- public.rls_auto_enable() already pins search_path = pg_catalog (left as is).

ALTER FUNCTION public.audit_orphan_bindings()                                              SET search_path = public, pg_temp;
ALTER FUNCTION public.check_rate_limit(text, text, integer, integer)                       SET search_path = public, pg_temp;
ALTER FUNCTION public.cleanup_orphan_anon_users()                                          SET search_path = public, pg_temp;
ALTER FUNCTION public.cleanup_rate_limits(interval)                                        SET search_path = public, pg_temp;
ALTER FUNCTION public.clear_supply_demand()                                                SET search_path = public, pg_temp;
ALTER FUNCTION public.expire_stale_pending_operations()                                    SET search_path = public, pg_temp;
ALTER FUNCTION public.get_bootstrap_telemetry_summary(timestamptz)                         SET search_path = public, pg_temp;
ALTER FUNCTION public.get_capacity_status()                                                SET search_path = public, pg_temp;
ALTER FUNCTION public.handle_new_user()                                                    SET search_path = public, pg_temp;
ALTER FUNCTION public.set_capacity(integer)                                                SET search_path = public, pg_temp;
ALTER FUNCTION public.submit_waitlist(text, text, text)                                    SET search_path = public, pg_temp;
ALTER FUNCTION public.unlock_account(uuid, text)                                           SET search_path = public, pg_temp;
ALTER FUNCTION public.upsert_market_pressure(uuid, text, double precision, double precision) SET search_path = public, pg_temp;
ALTER FUNCTION public.upsert_supply_demand(text, double precision, double precision, integer) SET search_path = public, pg_temp;
ALTER FUNCTION public.upsert_user_streak(uuid, integer, integer, integer, date)            SET search_path = public, pg_temp;
-- is_game_admin(): search_path set in section 4.

-- ─── 3. Drop debug leftover _rt3(uuid) ──────────────────────────────────────
--
-- Not defined in any migration, no caller in src/, cloudflare/ or tests/.
-- SECURITY DEFINER and inserted fake server_game_state rows for any user id.
-- Already owner-only since 098. Definition backed up (see header).

DROP FUNCTION IF EXISTS public._rt3(uuid);

-- ─── 4. is_game_admin(): remove hardcoded bootstrap admin UUID ──────────────
--
-- Live version still contained
--   OR auth.uid()::text = '1b4d0dc3-e4d2-4fc0-b731-9782243ad061'
-- although migration 028 replaced it. Verified before applying: that user id
-- is present in public.admin_users with role 'super_admin' (and in
-- auth.users), so admin access for it continues via the admin_users lookup.
-- Body = migration 028 definition. Signature, LANGUAGE plpgsql, STABLE and
-- SECURITY DEFINER are unchanged; CREATE OR REPLACE keeps the existing ACL
-- (anon, authenticated, service_role EXECUTE) which RLS policies and
-- src/proxy.ts rely on. Grants are restated below for clarity.

CREATE OR REPLACE FUNCTION public.is_game_admin()
RETURNS boolean
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 FROM public.admin_users
    WHERE user_id = auth.uid()
      AND role IN ('admin', 'super_admin')
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.is_game_admin() FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.is_game_admin() TO anon, authenticated, service_role;
