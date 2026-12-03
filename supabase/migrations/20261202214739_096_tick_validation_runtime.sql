-- 096: Revive the validate-ticks anti-cheat cron (audit T7).
--
-- 1. Reschedules pg_cron job `validate-active-players-ticks` to the real route
--    /api/platform/cron/validate-ticks (066 pointed at /api/cron/validate-ticks,
--    which 404s — live net._http_response showed only 404s).
--    Secret handling: no secret is stored in this file. The job reads the
--    bearer secret at run time from Supabase Vault (secret name `cron_secret`)
--    and falls back to the `app.cron_secret` GUC used by 066. When neither is
--    configured the job sends NOTHING (instead of an unauthenticated request).
-- 2. Adds a run-level lease (cron_run_leases + try_acquire_cron_lease /
--    release_cron_lease) so overlapping runs cannot double-flag a player.
--    A row lease is used instead of pg_try_advisory_lock because each
--    PostgREST RPC runs on a pooled connection/transaction, so a session
--    advisory lock could not be reliably released by a later RPC call.
-- 3. Adds tick_validation_baselines: the server-owned money snapshot per
--    player recorded by the previous validation run. The money bound is
--    `baseline.money + max earnable since baseline.validated_at` instead of
--    being anchored on the (possibly inflated) money under test.
--
-- Safety:
--   * Additive only (new tables + functions); nothing dropped except the
--     cron job definition, which is recreated in the same block.
--   * New tables have RLS enabled with no policies and no anon/authenticated
--     grants; functions are SECURITY DEFINER, executable by service_role only.
--   * The application code degrades safely without this migration: the run
--     is skipped when the lease RPC is missing, and the money bound check is
--     skipped when the baseline RPCs are missing (never a false flag).
--   * Idempotent: IF NOT EXISTS / CREATE OR REPLACE / unschedule-then-schedule.

BEGIN;

-- ── Run-level lease ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.cron_run_leases (
  job_name TEXT PRIMARY KEY CHECK (length(job_name) BETWEEN 1 AND 100),
  holder UUID NOT NULL,
  locked_until TIMESTAMPTZ NOT NULL,
  acquired_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.cron_run_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.cron_run_leases FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.try_acquire_cron_lease(
  p_job_name TEXT,
  p_holder UUID,
  p_ttl_seconds INTEGER
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rows INTEGER;
BEGIN
  IF p_job_name IS NULL OR length(p_job_name) NOT BETWEEN 1 AND 100
    OR p_holder IS NULL
    OR p_ttl_seconds IS NULL OR p_ttl_seconds < 1 OR p_ttl_seconds > 3600 THEN
    RAISE EXCEPTION 'Invalid cron lease request';
  END IF;

  -- Concurrent callers serialize on the primary key; the loser re-evaluates
  -- the WHERE against the winner's fresh lease and updates 0 rows.
  INSERT INTO public.cron_run_leases AS l (job_name, holder, locked_until, acquired_at)
  VALUES (p_job_name, p_holder, now() + make_interval(secs => p_ttl_seconds), now())
  ON CONFLICT (job_name) DO UPDATE
    SET holder = EXCLUDED.holder,
        locked_until = EXCLUDED.locked_until,
        acquired_at = EXCLUDED.acquired_at
    WHERE l.locked_until <= now();

  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.release_cron_lease(
  p_job_name TEXT,
  p_holder UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM public.cron_run_leases
  WHERE job_name = p_job_name AND holder = p_holder;
END;
$$;

REVOKE ALL ON FUNCTION public.try_acquire_cron_lease(TEXT, UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.try_acquire_cron_lease(TEXT, UUID, INTEGER) TO service_role;
REVOKE ALL ON FUNCTION public.release_cron_lease(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_cron_lease(TEXT, UUID) TO service_role;

-- ── Server-owned validation baselines ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tick_validation_baselines (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  money NUMERIC NOT NULL CHECK (money >= 0),
  game_tick BIGINT NOT NULL CHECK (game_tick >= 0),
  validated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.tick_validation_baselines ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.tick_validation_baselines FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE public.tick_validation_baselines IS
  'Money snapshot per player taken by the validate-ticks cron (DB clock). Anchors the max-possible-money bound for the next run.';

CREATE OR REPLACE FUNCTION public.get_tick_validation_baselines(p_user_ids UUID[])
RETURNS TABLE (user_id UUID, money NUMERIC, validated_at TIMESTAMPTZ)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_ids IS NULL OR cardinality(p_user_ids) > 10000 THEN
    RAISE EXCEPTION 'p_user_ids must be a non-null array of at most 10000 ids';
  END IF;
  RETURN QUERY
    SELECT b.user_id, b.money, b.validated_at
    FROM public.tick_validation_baselines b
    WHERE b.user_id = ANY (p_user_ids);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_tick_validation_baselines(p_rows JSONB)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  IF p_rows IS NULL OR jsonb_typeof(p_rows) <> 'array' OR jsonb_array_length(p_rows) > 10000 THEN
    RAISE EXCEPTION 'p_rows must be a JSONB array of at most 10000 entries';
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_rows) AS r(user_id UUID, money NUMERIC, game_tick BIGINT)
    WHERE r.user_id IS NULL OR r.money IS NULL OR r.money < 0
      OR r.game_tick IS NULL OR r.game_tick < 0
  ) THEN
    RAISE EXCEPTION 'Invalid tick validation baseline row';
  END IF;

  -- validated_at is always the DB clock; callers cannot supply it.
  INSERT INTO public.tick_validation_baselines AS b (user_id, money, game_tick, validated_at)
  SELECT r.user_id, r.money, r.game_tick, now()
  FROM jsonb_to_recordset(p_rows) AS r(user_id UUID, money NUMERIC, game_tick BIGINT)
  WHERE EXISTS (SELECT 1 FROM auth.users u WHERE u.id = r.user_id)
  ON CONFLICT (user_id) DO UPDATE
    SET money = EXCLUDED.money,
        game_tick = EXCLUDED.game_tick,
        validated_at = EXCLUDED.validated_at;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.get_tick_validation_baselines(UUID[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_tick_validation_baselines(UUID[]) TO service_role;
REVOKE ALL ON FUNCTION public.record_tick_validation_baselines(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_tick_validation_baselines(JSONB) TO service_role;

COMMIT;

-- ── pg_cron: correct URL, secret resolved at run time ─────────────────────
-- Shadow-DB guard: pg_cron is not loaded on the shadow DB.
DO $cron_096$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON p.pronamespace = n.oid
    WHERE p.proname = 'schedule' AND n.nspname = 'cron'
  ) THEN
    RAISE NOTICE '[096] pg_cron not loaded; skipping cron job schedule';
    RETURN;
  END IF;

  PERFORM cron.unschedule(jobid)
  FROM cron.job
  WHERE jobname = 'validate-active-players-ticks';

  PERFORM cron.schedule(
    'validate-active-players-ticks',
    '*/30 * * * *',
    $job$
      SELECT net.http_post(
        url := 'https://industryx.vercel.app/api/platform/cron/validate-ticks',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || s.secret
        ),
        body := '{}'::jsonb
      ) AS request_id
      FROM (
        SELECT COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'cron_secret' LIMIT 1),
          NULLIF(current_setting('app.cron_secret', true), '')
        ) AS secret
      ) AS s
      WHERE s.secret IS NOT NULL AND s.secret <> '';
    $job$
  );
END
$cron_096$;
