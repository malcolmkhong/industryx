-- ============================================================================
-- Migration 104: account retention + fix nightly cleanup job
-- ============================================================================
-- 1. daily-cleanup-3am failed every night: it ordered rate_limits by a
--    non-existent created_at column, so player_actions 90-day cleanup never
--    ran. Use window_start (the real column).
-- 2. Retention policy (owner decision 2026-12-03):
--      * guest (anonymous) accounts: deleted after 90 days without activity
--      * signed-in accounts (Google / GitHub): deleted after 365 days
--      * admins (admin_users): never deleted
--    Activity = latest of account creation, last sign-in, profile
--    last_active, game tick, save, and session heartbeat.
--    Deletion goes through delete_player_cascade (migration 103). Nothing
--    about deleted players is kept; the job returns counts only.
--    Safety cap: at most p_limit (default 500) accounts per run.
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.run_account_retention(p_limit integer DEFAULT 500)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_limit   integer := LEAST(GREATEST(COALESCE(p_limit, 500), 0), 500);
  v_guests  integer := 0;
  v_users   integer := 0;
  v_failed  integer := 0;
  r         record;
  v_result  jsonb;
BEGIN
  FOR r IN
    WITH activity AS (
      SELECT
        u.id,
        COALESCE(u.is_anonymous, false) AS is_guest,
        GREATEST(
          u.created_at,
          COALESCE(u.last_sign_in_at, u.created_at),
          COALESCE(p.last_active, u.created_at),
          COALESCE(s.last_tick_at, u.created_at),
          COALESCE(s.last_saved_at, u.created_at),
          COALESCE(ps.last_heartbeat_at, u.created_at)
        ) AS last_activity
      FROM auth.users u
      LEFT JOIN public.profiles p ON p.id = u.id
      LEFT JOIN public.server_game_state s ON s.user_id = u.id
      LEFT JOIN public.player_sessions ps ON ps.user_id = u.id
      WHERE NOT EXISTS (SELECT 1 FROM public.admin_users a WHERE a.user_id = u.id)
    )
    SELECT id, is_guest
    FROM activity
    WHERE (is_guest AND last_activity < now() - interval '90 days')
       OR (NOT is_guest AND last_activity < now() - interval '365 days')
    ORDER BY last_activity
    LIMIT v_limit
  LOOP
    v_result := public.delete_player_cascade(r.id);
    IF COALESCE((v_result->>'ok')::boolean, false) THEN
      IF r.is_guest THEN v_guests := v_guests + 1; ELSE v_users := v_users + 1; END IF;
    ELSE
      v_failed := v_failed + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'deleted_guests', v_guests,
    'deleted_users', v_users,
    'failed', v_failed,
    'limit', v_limit
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.run_account_retention(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_account_retention(integer) TO service_role;

SELECT cron.schedule(
  'daily-cleanup-3am',
  '0 3 * * *',
  $job$
    -- player_actions: keep last 90 days
    DELETE FROM public.player_actions
    WHERE created_at < now() - interval '90 days';

    -- rate_limits: cap at 100k rows (newest windows kept)
    DELETE FROM public.rate_limits
    WHERE id NOT IN (
      SELECT id FROM public.rate_limits ORDER BY window_start DESC LIMIT 100000
    );

    -- account retention: guests 90 days, signed-in 365 days, admins never
    SELECT public.run_account_retention(500);
  $job$
);

COMMIT;
