-- ============================================================================
-- Migration 103: fix delete_player_cascade
-- ============================================================================
-- Bug: DELETE FROM auth.users failed with
--   "violates foreign key constraint profiles_id_fkey on table profiles"
-- because profiles.id (and several other columns) reference auth.users with
-- ON DELETE NO ACTION. Admin "delete player" therefore never worked.
--
-- Fix: before deleting the auth user, clear or delete every row that points
-- at it through a NO ACTION reference, and remove the player's rows from
-- tables that store the user id without a foreign key. Tables with
-- ON DELETE CASCADE (server_game_state, player_actions, trade_history, ...)
-- are still removed by the final DELETE.
--
-- Kept (anonymised) on purpose:
--   * admin_actions.target_user_id  -> NULL (admin audit trail)
--   * merge_audit_log.*_user_id     -> NULL (security audit trail)
--   * other users' references       -> NULL (admin_users.added_by,
--     cheat_investigations.resolved_by, *.superseded_by,
--     profiles.linked_account_id, merge_receipts.archived_user_id)
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.delete_player_cascade(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth', 'pg_temp'
AS $function$
DECLARE
  v_existed BOOLEAN;
  v_tombstoned_admin_actions INT;
  v_deleted_guest_identities INT;
  v_deleted_device_bindings INT;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'USER_ID_REQUIRED');
  END IF;

  SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) INTO v_existed;
  IF NOT v_existed THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'USER_NOT_FOUND', 'user_id', p_user_id);
  END IF;

  -- Audit trails: keep the row, drop the link to the deleted user.
  WITH updated AS (
    UPDATE public.admin_actions SET target_user_id = NULL
    WHERE target_user_id = p_user_id RETURNING 1
  )
  SELECT COUNT(*) FROM updated INTO v_tombstoned_admin_actions;

  UPDATE public.merge_audit_log SET guest_user_id = NULL WHERE guest_user_id = p_user_id;
  UPDATE public.merge_audit_log SET google_user_id = NULL WHERE google_user_id = p_user_id;
  UPDATE public.merge_audit_log SET actor_user_id = NULL WHERE actor_user_id = p_user_id;

  -- Other rows that merely mention this user (NO ACTION references).
  UPDATE public.admin_users SET added_by = NULL WHERE added_by = p_user_id;
  UPDATE public.cheat_investigations SET resolved_by = NULL WHERE resolved_by = p_user_id;
  UPDATE public.device_bindings SET superseded_by = NULL WHERE superseded_by = p_user_id;
  UPDATE public.guest_identities SET superseded_by = NULL WHERE superseded_by = p_user_id;
  UPDATE public.profiles SET linked_account_id = NULL WHERE linked_account_id = p_user_id;
  UPDATE public.merge_receipts SET archived_user_id = NULL WHERE archived_user_id = p_user_id;

  -- Rows owned by this user that block or outlive the auth delete.
  DELETE FROM public.merge_receipts WHERE kept_user_id = p_user_id;
  DELETE FROM public.guest_state_archive WHERE archived_by_auth_user_id = p_user_id;

  WITH deleted AS (DELETE FROM public.guest_identities WHERE user_id = p_user_id RETURNING 1)
  SELECT COUNT(*) FROM deleted INTO v_deleted_guest_identities;
  WITH deleted AS (DELETE FROM public.device_bindings WHERE user_id = p_user_id RETURNING 1)
  SELECT COUNT(*) FROM deleted INTO v_deleted_device_bindings;

  -- Per-user rows stored without a foreign key.
  DELETE FROM public.bootstrap_telemetry WHERE user_id = p_user_id;
  DELETE FROM public.market_player_pressure WHERE user_id = p_user_id;
  DELETE FROM public.request_ip_log WHERE user_id = p_user_id;

  DELETE FROM public.profiles WHERE id = p_user_id;

  -- CASCADE removes server_game_state, player_actions, trade_history,
  -- leaderboard, daily_rewards, sessions, tickets, ...
  DELETE FROM auth.users WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'tombstoned_admin_actions', v_tombstoned_admin_actions,
    'deleted_guest_identities', v_deleted_guest_identities,
    'deleted_device_bindings', v_deleted_device_bindings
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_player_cascade(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_player_cascade(uuid) TO service_role;

COMMIT;
