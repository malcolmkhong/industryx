-- 095: Reconcile apply_market_tick with the repo migration chain (audit T6).
--
-- Live drift found (read-only inspection, 2026-12-03):
--   * public.apply_market_tick(bigint, jsonb, real, jsonb, jsonb) still exists.
--     It was created by 20260622141129_039_apply_market_tick.sql, which sorts
--     AFTER the 052/053 migrations that drop the NUMERIC 5-arg variant, so no
--     later migration ever removed it. It was SECURITY DEFINER and executable
--     by PUBLIC/anon/authenticated (revoked manually 2026-12-03). Callers
--     sending the legacy 5-key payload were silently routed to it, so
--     global_event_next_check_at stayed NULL and the global-event scheduler
--     never ran.
--   * public.apply_market_tick(bigint, jsonb, jsonb, numeric, jsonb, jsonb,
--     timestamptz, timestamptz) matches 20260718202318 exactly and is kept.
--   * public.global_market_event_schedule exists but its 'global' row is
--     missing, so the scheduler cannot parse a schedule.
--
-- This migration:
--   1. Drops every legacy 5-arg overload (IF EXISTS — idempotent).
--   2. Asserts the canonical 8-arg function exists (fails loudly otherwise,
--      instead of leaving the market with no gate).
--   3. Re-asserts the 8-arg grants (service_role only).
--   4. Re-seeds the global schedule row with the 20260718202318 defaults
--      (ON CONFLICT DO NOTHING — never overwrites operator tuning).
--
-- Safe to apply before or after the worker redeploy:
--   * Old worker (5-key payload) + this migration => RPC resolves to no
--     function => PostgREST 404 => worker logs "RPC rejected tick" and the
--     market pauses until the new worker is deployed. Deploy the worker
--     right after applying (see report) to keep the gap to one cron tick.
--   * New worker (8-key payload) works with or without this migration.
-- No table or column is dropped. Data is not modified except the schedule
-- seed row.

BEGIN;

DROP FUNCTION IF EXISTS public.apply_market_tick(BIGINT, JSONB, REAL, JSONB, JSONB);
DROP FUNCTION IF EXISTS public.apply_market_tick(BIGINT, JSONB, JSONB, NUMERIC, JSONB);

DO $assert_095$
BEGIN
  IF to_regprocedure(
    'public.apply_market_tick(bigint, jsonb, jsonb, numeric, jsonb, jsonb, timestamptz, timestamptz)'
  ) IS NULL THEN
    RAISE EXCEPTION
      '[095] canonical apply_market_tick(8 args) missing; apply 20260718202318 first';
  END IF;

  IF (
    SELECT count(*) FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'apply_market_tick'
  ) <> 1 THEN
    RAISE EXCEPTION '[095] unexpected extra apply_market_tick overloads remain';
  END IF;
END
$assert_095$;

REVOKE EXECUTE ON FUNCTION public.apply_market_tick(BIGINT, JSONB, JSONB, NUMERIC, JSONB, JSONB, TIMESTAMPTZ, TIMESTAMPTZ) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.apply_market_tick(BIGINT, JSONB, JSONB, NUMERIC, JSONB, JSONB, TIMESTAMPTZ, TIMESTAMPTZ) FROM anon;
REVOKE EXECUTE ON FUNCTION public.apply_market_tick(BIGINT, JSONB, JSONB, NUMERIC, JSONB, JSONB, TIMESTAMPTZ, TIMESTAMPTZ) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.apply_market_tick(BIGINT, JSONB, JSONB, NUMERIC, JSONB, JSONB, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

INSERT INTO public.global_market_event_schedule (
  id, check_interval_seconds, trigger_chance, max_active_events, cooldown_seconds
)
VALUES ('global', 1800, 0.20, 1, 1800)
ON CONFLICT (id) DO NOTHING;

COMMIT;
