-- 105: resolve_account_progress_conflict_keep_auth
--
-- Problem: when a signed-in (Google/GitHub) account that ALREADY owns a
-- server_game_state row signs in on a device whose active_guest binding also
-- has progress, upgrade_guest_to_auth returns ACCOUNT_PROGRESS_CONFLICT and
-- never auto-merges. The conflict screen's "Continue with my account" button
-- had no server operation behind it, so the player was stuck.
--
-- This function is that operation. It keeps the authenticated account's
-- progress and releases this device's guest binding:
--   * the guest's active_guest binding on p_device_id -> status 'superseded'
--   * the guest's guest_identities rows -> superseded_by = auth user
--   * an active authenticated_association binding is ensured for the auth user
--
-- Nothing is deleted or overwritten. The guest's server_game_state row and
-- profile stay under the guest user id (recoverable by support); retention
-- policy decides when inactive guest rows are removed.
--
-- Fails closed (no changes) unless the device really is in the
-- ACCOUNT_PROGRESS_CONFLICT shape: an active guest binding with guest state,
-- and an active (non-guest) auth profile that already owns state.
--
-- Lock order matches upgrade_guest_to_auth: device lock, then users in UUID
-- order (lock_identity_users), then profiles, then state rows.

BEGIN;

CREATE OR REPLACE FUNCTION public.resolve_account_progress_conflict_keep_auth(
  p_auth_user_id UUID,
  p_device_id TEXT
)
RETURNS TABLE (
  status TEXT,
  archived_guest_id UUID,
  binding_id UUID,
  error_code TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_guest_id UUID;
  v_guest_binding_id UUID;
  v_binding_id UUID;
  v_auth_lifecycle TEXT;
  v_auth_is_guest BOOLEAN;
  v_guest_is_guest BOOLEAN;
  v_auth_has_state BOOLEAN := FALSE;
  v_guest_has_state BOOLEAN := FALSE;
BEGIN
  IF p_auth_user_id IS NULL OR p_device_id IS NULL OR length(btrim(p_device_id)) = 0 THEN
    status := 'INVALID_BOOTSTRAP_REQUEST';
    archived_guest_id := NULL;
    binding_id := NULL;
    error_code := 'INVALID_BOOTSTRAP_REQUEST';
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM public.lock_identity_device(p_device_id);

  SELECT binding.user_id, binding.id
    INTO v_guest_id, v_guest_binding_id
  FROM public.device_bindings AS binding
  WHERE binding.device_id = p_device_id
    AND binding.binding_type = 'active_guest'
    AND binding.status = 'active'
  ORDER BY binding.created_at ASC, binding.id ASC
  LIMIT 1
  FOR UPDATE;

  -- Nothing to resolve (already resolved, or never a conflict). The caller
  -- simply continues with the normal bootstrap.
  IF v_guest_id IS NULL THEN
    status := 'OK_NO_GUEST';
    archived_guest_id := NULL;
    binding_id := NULL;
    error_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_guest_id = p_auth_user_id THEN
    status := 'STATE_RECOVERY_REQUIRED';
    archived_guest_id := NULL;
    binding_id := NULL;
    error_code := 'STATE_RECOVERY_REQUIRED';
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM public.lock_identity_users(p_auth_user_id, v_guest_id);

  PERFORM 1
  FROM public.profiles AS profile
  WHERE profile.id IN (p_auth_user_id, v_guest_id)
  ORDER BY profile.id
  FOR UPDATE;

  SELECT profile.progress_lifecycle, profile.is_guest
    INTO v_auth_lifecycle, v_auth_is_guest
  FROM public.profiles AS profile
  WHERE profile.id = p_auth_user_id;

  IF NOT FOUND OR v_auth_is_guest IS TRUE OR v_auth_lifecycle IS DISTINCT FROM 'active' THEN
    status := 'STATE_RECOVERY_REQUIRED';
    archived_guest_id := NULL;
    binding_id := NULL;
    error_code := 'STATE_RECOVERY_REQUIRED';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT profile.is_guest
    INTO v_guest_is_guest
  FROM public.profiles AS profile
  WHERE profile.id = v_guest_id;

  PERFORM 1
  FROM public.server_game_state AS state
  WHERE state.user_id IN (p_auth_user_id, v_guest_id)
  ORDER BY state.user_id
  FOR UPDATE;

  SELECT EXISTS (
    SELECT 1 FROM public.server_game_state AS state WHERE state.user_id = p_auth_user_id
  ) INTO v_auth_has_state;

  SELECT EXISTS (
    SELECT 1 FROM public.server_game_state AS state WHERE state.user_id = v_guest_id
  ) INTO v_guest_has_state;

  -- Only the ACCOUNT_PROGRESS_CONFLICT shape may be resolved here. Any other
  -- shape belongs to upgrade_guest_to_auth (e.g. a fresh auth account must
  -- receive the guest progress, never discard it).
  IF v_guest_is_guest IS DISTINCT FROM TRUE
     OR NOT v_auth_has_state
     OR NOT v_guest_has_state
  THEN
    status := 'NOT_IN_CONFLICT';
    archived_guest_id := NULL;
    binding_id := NULL;
    error_code := 'NOT_IN_CONFLICT';
    RETURN NEXT;
    RETURN;
  END IF;

  UPDATE public.device_bindings
  SET status = 'superseded',
      superseded_by = p_auth_user_id,
      updated_at = NOW()
  WHERE id = v_guest_binding_id;

  UPDATE public.guest_identities
  SET superseded_at = NOW(),
      superseded_by = p_auth_user_id
  WHERE user_id = v_guest_id
    AND superseded_by IS NULL;

  SELECT binding.id
    INTO v_binding_id
  FROM public.device_bindings AS binding
  WHERE binding.device_id = p_device_id
    AND binding.user_id = p_auth_user_id
    AND binding.binding_type = 'authenticated_association'
    AND binding.status = 'active'
  ORDER BY binding.created_at ASC, binding.id ASC
  LIMIT 1
  FOR UPDATE;

  IF v_binding_id IS NULL THEN
    INSERT INTO public.device_bindings (device_id, user_id, binding_type, status)
    VALUES (p_device_id, p_auth_user_id, 'authenticated_association', 'active')
    RETURNING id INTO v_binding_id;
  END IF;

  status := 'OK_KEPT_AUTH';
  archived_guest_id := v_guest_id;
  binding_id := v_binding_id;
  error_code := NULL;
  RETURN NEXT;
  RETURN;
EXCEPTION
  WHEN OTHERS THEN
    status := 'RETRYABLE_FAILURE';
    archived_guest_id := NULL;
    binding_id := NULL;
    error_code := 'BOOTSTRAP_UNAVAILABLE';
    RETURN NEXT;
    RETURN;
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_account_progress_conflict_keep_auth(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_account_progress_conflict_keep_auth(UUID, TEXT)
  TO service_role;

COMMENT ON FUNCTION public.resolve_account_progress_conflict_keep_auth(UUID, TEXT) IS
  'ACCOUNT_PROGRESS_CONFLICT resolution: keep the signed-in account progress, '
  'supersede this device''s guest binding. Never deletes or overwrites state. '
  'service_role only; called by /api/auth/bootstrap with conflictResolution=keep_auth.';

-- ─── keep_guest ────────────────────────────────────────────────────────
--
-- The other explicit choice: the player wants THIS DEVICE'S GUEST progress
-- on their signed-in account (the usual "I played as a guest, now I sign in"
-- case when the account already had an older/empty save).
--
--   1. The account's current server_game_state row is snapshotted into
--      guest_state_archive (to_jsonb of the whole row; recoverable by
--      support). policy_applied = 'explicit_conflict' (allowed by the CHECK),
--      reason = 'account_progress_conflict_keep_guest' (or '..._auto' when the account was empty).
--   2. The account's row is UPDATED in place with the guest row's progress
--      columns (an in-place update keeps the user_id, so the
--      initial-write guard trigger does not fire). state_version becomes
--      max(auth, guest) + 1 so every client CAS base is invalidated.
--   3. The guest row is deleted (the progress now lives on the account; no
--      duplicate copy may stay reachable) and the guest profile is moved to
--      'recovery_required' exactly as upgrade_guest_to_auth does on a move.
--   4. Guest binding / identities superseded, auth association ensured.
--
-- Refuses (no changes) if either row is locked or the device is not in the
-- ACCOUNT_PROGRESS_CONFLICT shape.
--
-- p_only_if_auth_empty = TRUE is the AUTOMATIC path used by bootstrap right
-- after upgrade_guest_to_auth reports ACCOUNT_PROGRESS_CONFLICT: the move
-- only happens when the account's row holds no real progress (judged here,
-- under the same row locks):
--   total_money_earned = 0, research_points = 0, buildings_count = 0,
--   buildings / completed_research empty, no prestige level,
--   money <= game_config_game.starting_money (2000 fallback).
-- game_tick is deliberately ignored: an account that only idled has nothing
-- to lose. Otherwise it returns status 'ACCOUNT_PROGRESS_CONFLICT' and
-- changes nothing, and the player gets the explicit choice screen.
-- The replaced (empty) account row is still archived, so even the automatic
-- path is recoverable.

CREATE OR REPLACE FUNCTION public.resolve_account_progress_conflict_keep_guest(
  p_auth_user_id UUID,
  p_device_id TEXT,
  p_only_if_auth_empty BOOLEAN DEFAULT FALSE
)
RETURNS TABLE (
  status TEXT,
  archived_guest_id UUID,
  binding_id UUID,
  archive_receipt_id UUID,
  error_code TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_guest_id UUID;
  v_guest_binding_id UUID;
  v_binding_id UUID;
  v_archive_id UUID;
  v_auth_lifecycle TEXT;
  v_auth_is_guest BOOLEAN;
  v_guest_is_guest BOOLEAN;
  v_auth_row public.server_game_state%ROWTYPE;
  v_guest_row public.server_game_state%ROWTYPE;
  v_starting_money NUMERIC;
  v_auth_empty BOOLEAN;
BEGIN
  IF p_auth_user_id IS NULL OR p_device_id IS NULL OR length(btrim(p_device_id)) = 0 THEN
    status := 'INVALID_BOOTSTRAP_REQUEST';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := 'INVALID_BOOTSTRAP_REQUEST';
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM public.lock_identity_device(p_device_id);

  SELECT binding.user_id, binding.id
    INTO v_guest_id, v_guest_binding_id
  FROM public.device_bindings AS binding
  WHERE binding.device_id = p_device_id
    AND binding.binding_type = 'active_guest'
    AND binding.status = 'active'
  ORDER BY binding.created_at ASC, binding.id ASC
  LIMIT 1
  FOR UPDATE;

  IF v_guest_id IS NULL THEN
    status := 'OK_NO_GUEST';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := NULL;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_guest_id = p_auth_user_id THEN
    status := 'STATE_RECOVERY_REQUIRED';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := 'STATE_RECOVERY_REQUIRED';
    RETURN NEXT;
    RETURN;
  END IF;

  PERFORM public.lock_identity_users(p_auth_user_id, v_guest_id);

  PERFORM 1
  FROM public.profiles AS profile
  WHERE profile.id IN (p_auth_user_id, v_guest_id)
  ORDER BY profile.id
  FOR UPDATE;

  SELECT profile.progress_lifecycle, profile.is_guest
    INTO v_auth_lifecycle, v_auth_is_guest
  FROM public.profiles AS profile
  WHERE profile.id = p_auth_user_id;

  IF NOT FOUND OR v_auth_is_guest IS TRUE OR v_auth_lifecycle IS DISTINCT FROM 'active' THEN
    status := 'STATE_RECOVERY_REQUIRED';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := 'STATE_RECOVERY_REQUIRED';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT profile.is_guest
    INTO v_guest_is_guest
  FROM public.profiles AS profile
  WHERE profile.id = v_guest_id;

  PERFORM 1
  FROM public.server_game_state AS state
  WHERE state.user_id IN (p_auth_user_id, v_guest_id)
  ORDER BY state.user_id
  FOR UPDATE;

  SELECT * INTO v_auth_row FROM public.server_game_state WHERE user_id = p_auth_user_id;
  IF NOT FOUND THEN
    status := 'NOT_IN_CONFLICT';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := 'NOT_IN_CONFLICT';
    RETURN NEXT;
    RETURN;
  END IF;

  SELECT * INTO v_guest_row FROM public.server_game_state WHERE user_id = v_guest_id;
  IF NOT FOUND OR v_guest_is_guest IS DISTINCT FROM TRUE THEN
    status := 'NOT_IN_CONFLICT';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := 'NOT_IN_CONFLICT';
    RETURN NEXT;
    RETURN;
  END IF;

  IF COALESCE(p_only_if_auth_empty, FALSE) THEN
    SELECT starting_money::numeric INTO v_starting_money
    FROM public.game_config_game
    WHERE id = 'global';
    v_starting_money := COALESCE(v_starting_money, 2000);

    v_auth_empty :=
      COALESCE(v_auth_row.total_money_earned, 0) = 0
      AND COALESCE(v_auth_row.research_points, 0) = 0
      AND COALESCE(v_auth_row.buildings_count, 0) = 0
      AND (jsonb_typeof(v_auth_row.buildings) IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_auth_row.buildings) = 0)
      AND (jsonb_typeof(v_auth_row.completed_research) IS DISTINCT FROM 'array'
           OR jsonb_array_length(v_auth_row.completed_research) = 0)
      AND COALESCE(v_auth_row.money, 0) <= v_starting_money
      AND COALESCE(
            CASE WHEN (v_auth_row.full_state->>'prestigeLevel') ~ '^[0-9]+$'
                 THEN (v_auth_row.full_state->>'prestigeLevel')::int END,
            0) = 0;

    IF NOT v_auth_empty THEN
      status := 'ACCOUNT_PROGRESS_CONFLICT';
      archived_guest_id := v_guest_id; binding_id := NULL; archive_receipt_id := NULL;
      error_code := 'ACCOUNT_PROGRESS_CONFLICT';
      RETURN NEXT;
      RETURN;
    END IF;
  END IF;

  -- Moderation locks are never bypassed by a player choice.
  IF v_auth_row.is_locked OR v_guest_row.is_locked THEN
    status := 'ACCOUNT_LOCKED';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := 'STATE_RECOVERY_REQUIRED';
    RETURN NEXT;
    RETURN;
  END IF;

  -- 1. Recoverable snapshot of the account's replaced progress.
  UPDATE public.guest_state_archive
  SET is_latest = FALSE
  WHERE guest_user_id = p_auth_user_id
    AND is_latest = TRUE;

  INSERT INTO public.guest_state_archive (
    guest_user_id, archived_by_auth_user_id, archived_at, policy_applied,
    reason, full_state_snapshot, money, game_tick, is_latest
  ) VALUES (
    p_auth_user_id, p_auth_user_id, NOW(), 'explicit_conflict',
    CASE WHEN COALESCE(p_only_if_auth_empty, FALSE)
         THEN 'account_progress_conflict_keep_guest_auto'
         ELSE 'account_progress_conflict_keep_guest' END,
    to_jsonb(v_auth_row),
    v_auth_row.money, v_auth_row.game_tick, TRUE
  )
  RETURNING id INTO v_archive_id;

  -- 2. Account takes the guest's progress (in place, same user_id).
  UPDATE public.server_game_state
  SET money = v_guest_row.money,
      total_money_earned = v_guest_row.total_money_earned,
      research_points = v_guest_row.research_points,
      buildings = v_guest_row.buildings,
      buildings_count = v_guest_row.buildings_count,
      completed_research = v_guest_row.completed_research,
      resources = v_guest_row.resources,
      workers = v_guest_row.workers,
      game_tick = v_guest_row.game_tick,
      game_speed = v_guest_row.game_speed,
      full_state = v_guest_row.full_state,
      state_hash = v_guest_row.state_hash,
      state_version = GREATEST(v_auth_row.state_version, v_guest_row.state_version) + 1,
      last_tick_at = v_guest_row.last_tick_at,
      last_saved_at = v_guest_row.last_saved_at,
      last_trade_at = v_guest_row.last_trade_at,
      cheat_flag_count = GREATEST(v_auth_row.cheat_flag_count, v_guest_row.cheat_flag_count),
      market_supply = v_guest_row.market_supply,
      payload_schema_version = v_guest_row.payload_schema_version,
      payload_lifecycle = v_guest_row.payload_lifecycle,
      payload_checksum = v_guest_row.payload_checksum
  WHERE user_id = p_auth_user_id;

  -- 3. No second reachable copy of the moved progress.
  DELETE FROM public.server_game_state WHERE user_id = v_guest_id;

  UPDATE public.profiles
  SET progress_lifecycle = 'recovery_required'
  WHERE id = v_guest_id
    AND progress_lifecycle = 'active';

  -- 4. Device ownership moves to the account.
  UPDATE public.device_bindings
  SET status = 'superseded',
      superseded_by = p_auth_user_id,
      updated_at = NOW()
  WHERE id = v_guest_binding_id;

  UPDATE public.guest_identities
  SET superseded_at = NOW(),
      superseded_by = p_auth_user_id
  WHERE user_id = v_guest_id
    AND superseded_by IS NULL;

  SELECT binding.id
    INTO v_binding_id
  FROM public.device_bindings AS binding
  WHERE binding.device_id = p_device_id
    AND binding.user_id = p_auth_user_id
    AND binding.binding_type = 'authenticated_association'
    AND binding.status = 'active'
  ORDER BY binding.created_at ASC, binding.id ASC
  LIMIT 1
  FOR UPDATE;

  IF v_binding_id IS NULL THEN
    INSERT INTO public.device_bindings (device_id, user_id, binding_type, status)
    VALUES (p_device_id, p_auth_user_id, 'authenticated_association', 'active')
    RETURNING id INTO v_binding_id;
  END IF;

  status := 'OK_KEPT_GUEST';
  archived_guest_id := v_guest_id;
  binding_id := v_binding_id;
  archive_receipt_id := v_archive_id;
  error_code := NULL;
  RETURN NEXT;
  RETURN;
EXCEPTION
  WHEN OTHERS THEN
    status := 'RETRYABLE_FAILURE';
    archived_guest_id := NULL; binding_id := NULL; archive_receipt_id := NULL;
    error_code := 'BOOTSTRAP_UNAVAILABLE';
    RETURN NEXT;
    RETURN;
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_account_progress_conflict_keep_guest(UUID, TEXT, BOOLEAN)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_account_progress_conflict_keep_guest(UUID, TEXT, BOOLEAN)
  TO service_role;

COMMENT ON FUNCTION public.resolve_account_progress_conflict_keep_guest(UUID, TEXT, BOOLEAN) IS
  'ACCOUNT_PROGRESS_CONFLICT resolution: put this device''s guest progress on the '
  'signed-in account. The account''s previous row is snapshotted into '
  'guest_state_archive first. service_role only; called by /api/auth/bootstrap '
  'with conflictResolution=keep_guest.';

COMMIT;
