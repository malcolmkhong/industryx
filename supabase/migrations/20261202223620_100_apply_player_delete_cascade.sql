-- ============================================================================
-- Migration: 100_apply_player_delete_cascade
-- Description: Re-apply 090_player_delete_cascade, which never ran on the live
--              database (delete_player_cascade missing → admin player delete
--              failed in production).
--
-- Difference from 090: 090 replaces admin_actions_action_type_check with a
-- list that DROPS action types added later (create/update/delete_config_row,
-- add/remove_admin, change_admin_role). Applying 090 verbatim would break
-- admin config + admin-management audit logging. This migration keeps every
-- action type currently allowed and adds 'delete_account' and
-- 'bulk_delete_accounts'. It also allows the action types the app already
-- logs through logAdminAction() that the live CHECK rejected, so those audit
-- rows stop being dropped.
--
-- Idempotent: DROP CONSTRAINT IF EXISTS + ADD, CREATE OR REPLACE FUNCTION.
-- ============================================================================

BEGIN;

-- 1. RESTRICT → CASCADE FKs that block auth.users deletion (same as 090).
ALTER TABLE public.game_state_recovery_cases
  DROP CONSTRAINT IF EXISTS game_state_recovery_cases_user_id_fkey;
ALTER TABLE public.game_state_recovery_cases
  ADD CONSTRAINT game_state_recovery_cases_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public.game_state_recovery_cases
  DROP CONSTRAINT IF EXISTS game_state_recovery_cases_approved_by_fkey;
ALTER TABLE public.game_state_recovery_cases
  ADD CONSTRAINT game_state_recovery_cases_approved_by_fkey
  FOREIGN KEY (approved_by) REFERENCES auth.users(id) ON DELETE CASCADE;

ALTER TABLE public.game_state_recovery_receipts
  DROP CONSTRAINT IF EXISTS game_state_recovery_receipts_user_id_fkey;
ALTER TABLE public.game_state_recovery_receipts
  ADD CONSTRAINT game_state_recovery_receipts_user_id_fkey
  FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- 2. admin_actions.action_type: keep all current types, add delete events.
ALTER TABLE public.admin_actions DROP CONSTRAINT IF EXISTS admin_actions_action_type_check;
ALTER TABLE public.admin_actions
  ADD CONSTRAINT admin_actions_action_type_check
  CHECK (action_type IN (
    'lock_account',
    'unlock_account',
    'reset_state',
    'edit_state',
    'create_config_row',
    'update_config_row',
    'delete_config_row',
    'resolve_investigation',
    'dismiss_investigation',
    'add_admin',
    'remove_admin',
    'change_admin_role',
    'delete_account',
    'bulk_delete_accounts',
    -- Types the application already writes via logAdminAction() but which
    -- the live CHECK rejected (audit rows were silently lost):
    'admin_money_reset',
    'grant_permission',
    'revoke_permission',
    'market.clear_circuit_breakers',
    'system.clear_canonical_cache',
    'support.accept_ticket',
    'support.resolve_ticket',
    'support.send_message',
    'support.approve_state_recovery',
    'support.complete_state_recovery'
  ));

-- 3. delete_player_cascade(p_user_id) — identical body to 090.
CREATE OR REPLACE FUNCTION public.delete_player_cascade(p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_existed BOOLEAN;
  v_deleted_admin_actions INT;
  v_deleted_guest_identities INT;
  v_deleted_device_bindings INT;
BEGIN
  SELECT EXISTS (SELECT 1 FROM auth.users WHERE id = p_user_id) INTO v_existed;
  IF NOT v_existed THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'USER_NOT_FOUND', 'user_id', p_user_id);
  END IF;

  WITH updated AS (
    UPDATE public.admin_actions SET target_user_id = NULL
    WHERE target_user_id = p_user_id RETURNING 1
  )
  SELECT COUNT(*) FROM updated INTO v_deleted_admin_actions;

  WITH deleted AS (
    DELETE FROM public.guest_identities WHERE user_id = p_user_id RETURNING 1
  )
  SELECT COUNT(*) FROM deleted INTO v_deleted_guest_identities;

  WITH deleted AS (
    DELETE FROM public.device_bindings WHERE user_id = p_user_id RETURNING 1
  )
  SELECT COUNT(*) FROM deleted INTO v_deleted_device_bindings;

  DELETE FROM auth.users WHERE id = p_user_id;

  RETURN jsonb_build_object(
    'ok', true,
    'user_id', p_user_id,
    'tombstoned_admin_actions', v_deleted_admin_actions,
    'deleted_guest_identities', v_deleted_guest_identities,
    'deleted_device_bindings', v_deleted_device_bindings
  );
END;
$$;

REVOKE ALL ON FUNCTION public.delete_player_cascade(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_player_cascade(UUID) TO service_role;

COMMENT ON FUNCTION public.delete_player_cascade(UUID) IS
  'Server-only full player deletion. Tombstones admin_actions and cascades all related gameplay rows. Service-role only.';

COMMIT;
