-- Migration 097: Timestamp / tick column consistency (SERVER_TIME_AUDIT C1-C3)
--
-- C1  profiles.created_at and profiles.last_active are `timestamp without
--     time zone` (DB-004 requires TIMESTAMPTZ). Every writer stores UTC
--     wall-clock digits (Supabase sessions run in UTC and ISO `...Z` input
--     to a naive timestamp keeps the UTC digits), so the stored values are
--     reinterpreted as UTC: `USING col AT TIME ZONE 'UTC'`.
-- C2  server_market_state.tick is `integer` while apply_market_tick(p_tick
--     bigint, ...) and the application treat it as bigint. Widen to bigint
--     (lossless; current max tick is far below 2^31 but grows forever).
-- C3  server_game_state, server_market_state, user_streaks and
--     market_supply_demand have no BEFORE UPDATE trigger maintaining
--     updated_at, so the column only reflects whatever clock the writer
--     happened to use (Node vs DB). Attach the existing
--     public.set_updated_at() trigger function (migration 027: sets
--     NEW.updated_at = NOW(), i.e. the DB clock). server_game_state has no
--     updated_at column at all; it is added (additive, defaulted).
--
-- Pre-flight facts (read-only check against the live project, 2026-12-03):
--   profiles.created_at / last_active   timestamp without time zone, default now()
--   server_market_state.tick            integer NOT NULL DEFAULT 0 (1 row)
--   server_market_state.updated_at      timestamptz, default now()
--   user_streaks.updated_at             timestamptz NOT NULL, default now()
--   market_supply_demand.updated_at     timestamptz NOT NULL, default now()
--   server_game_state.updated_at        (column does not exist)
--   No views, RLS policies or indexes reference the altered columns.
--   Functions touching server_game_state via %ROWTYPE / SELECT * INTO are
--   resolved at call time and tolerate the additive column.
--
-- Idempotent: type changes run only when the column still has the old
-- type; triggers use the repo's DROP TRIGGER IF EXISTS + CREATE pattern
-- (PostgreSQL has no CREATE TRIGGER IF NOT EXISTS).
-- No data is deleted. ALTER COLUMN TYPE rewrites `profiles` and
-- `server_market_state` (both small) under an ACCESS EXCLUSIVE lock.

BEGIN;

-- ── C1: profiles timestamps → timestamptz ────────────────────────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles'
      AND column_name = 'created_at' AND data_type = 'timestamp without time zone'
  ) THEN
    ALTER TABLE public.profiles
      ALTER COLUMN created_at TYPE timestamptz USING created_at AT TIME ZONE 'UTC',
      ALTER COLUMN created_at SET DEFAULT now();
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'profiles'
      AND column_name = 'last_active' AND data_type = 'timestamp without time zone'
  ) THEN
    ALTER TABLE public.profiles
      ALTER COLUMN last_active TYPE timestamptz USING last_active AT TIME ZONE 'UTC',
      ALTER COLUMN last_active SET DEFAULT now();
  END IF;
END $$;

-- ── C2: server_market_state.tick integer → bigint ────────────────────────
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'server_market_state'
      AND column_name = 'tick' AND data_type = 'integer'
  ) THEN
    ALTER TABLE public.server_market_state
      ALTER COLUMN tick TYPE bigint USING tick::bigint;
  END IF;
END $$;

-- ── C3: updated_at maintained by the DB clock ────────────────────────────
-- Re-declare the shared trigger function exactly as migration 027 defines
-- it so this migration is self-contained on a fresh database.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$;

ALTER TABLE public.server_game_state
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DROP TRIGGER IF EXISTS trg_server_game_state_set_updated_at ON public.server_game_state;
CREATE TRIGGER trg_server_game_state_set_updated_at
  BEFORE UPDATE ON public.server_game_state
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_server_market_state_set_updated_at ON public.server_market_state;
CREATE TRIGGER trg_server_market_state_set_updated_at
  BEFORE UPDATE ON public.server_market_state
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_user_streaks_set_updated_at ON public.user_streaks;
CREATE TRIGGER trg_user_streaks_set_updated_at
  BEFORE UPDATE ON public.user_streaks
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_market_supply_demand_set_updated_at ON public.market_supply_demand;
CREATE TRIGGER trg_market_supply_demand_set_updated_at
  BEFORE UPDATE ON public.market_supply_demand
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

-- ── Verify ───────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_bad text;
BEGIN
  SELECT string_agg(table_name || '.' || column_name || '=' || data_type, ', ')
    INTO v_bad
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND (
      (table_name = 'profiles' AND column_name IN ('created_at', 'last_active')
        AND data_type <> 'timestamp with time zone')
      OR (table_name = 'server_market_state' AND column_name = 'tick'
        AND data_type <> 'bigint')
    );
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 097 failed: unexpected column types: %', v_bad;
  END IF;

  IF (
    SELECT count(*) FROM information_schema.triggers
    WHERE event_object_schema = 'public'
      AND trigger_name IN (
        'trg_server_game_state_set_updated_at',
        'trg_server_market_state_set_updated_at',
        'trg_user_streaks_set_updated_at',
        'trg_market_supply_demand_set_updated_at'
      )
  ) <> 4 THEN
    RAISE EXCEPTION 'Migration 097 failed: updated_at triggers missing';
  END IF;
END $$;

COMMIT;
