-- ============================================================================
-- Migration 101: extend audit action_type CHECK constraints
-- ============================================================================
-- Purpose:
--   1. player_actions: allow every server action dispatched by
--      /api/game/actions/* (src/lib/game/actions/server/shared/actionTypes.ts
--      VALID_ACTIONS) plus other types the app logs ('trade' from
--      /api/market/trades/execute, 'admin_money_reset' from admin
--      investigations). The live CHECK (migration 004) rejected collect_payout,
--      claim_daily_reward, fulfill_contract, upgrade_storage, do_prestige, the
--      research-queue actions, etc., so those audit rows were silently lost.
--   2. admin_actions: keep every type allowed by migration 100 and add the
--      admin manual job triggers written by
--      src/lib/admin/jobs/adminCronTrigger.server.ts.
--
-- Widening-only: every previously allowed value is kept.
-- ============================================================================

BEGIN;

ALTER TABLE public.player_actions DROP CONSTRAINT IF EXISTS player_actions_action_type_check;
ALTER TABLE public.player_actions ADD CONSTRAINT player_actions_action_type_check
  CHECK (action_type IN (
    -- migration 004 values
    'build', 'sell', 'buy', 'research', 'upgrade', 'transport',
    'save', 'load', 'tick', 'prestige', 'import', 'claim_quest',
    'hire_worker', 'assign_worker', 'upgrade_worker',
    'start_drone_mission', 'collect_drone',
    'buy_market', 'sell_market', 'toggle_building',
    'set_game_speed', 'bulk_build', 'bulk_sell',
    -- server actions missing from 004
    'cancel_research', 'add_research_to_queue', 'remove_research_from_queue',
    'upgrade_storage', 'collect_payout', 'set_payout_auto_collect', 'claim_daily_reward',
    'fulfill_contract', 'upgrade_transport_line', 'do_prestige',
    'buy_drone', 'upgrade_drone', 'load_blueprint',
    'start_mega_project', 'contribute_mega_project',
    -- other application log types
    'trade', 'admin_money_reset'
  ));

ALTER TABLE public.admin_actions DROP CONSTRAINT IF EXISTS admin_actions_action_type_check;
ALTER TABLE public.admin_actions ADD CONSTRAINT admin_actions_action_type_check
  CHECK (action_type IN (
    'lock_account', 'unlock_account', 'reset_state', 'edit_state',
    'create_config_row', 'update_config_row', 'delete_config_row',
    'resolve_investigation', 'dismiss_investigation',
    'add_admin', 'remove_admin', 'change_admin_role',
    'delete_account', 'bulk_delete_accounts',
    'admin_money_reset', 'grant_permission', 'revoke_permission',
    'market.clear_circuit_breakers', 'system.clear_canonical_cache',
    'support.accept_ticket', 'support.resolve_ticket', 'support.send_message',
    'support.approve_state_recovery', 'support.complete_state_recovery',
    -- admin manual job triggers
    'system.trigger_market_tick', 'system.trigger_validate_ticks'
  ));

COMMIT;
