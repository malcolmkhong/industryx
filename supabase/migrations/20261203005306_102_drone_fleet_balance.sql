-- 102: game_config_balance.droneFleet — drone fleet economy seed
--
-- Drone purchase / upgrade prices and caps were hard-coded in
-- src/lib/game/config/balance/droneFleetRules.ts. The server now reads them
-- from game_config_balance (key 'droneFleet') via getDroneFleetRules() and
-- fails closed (buy_drone / upgrade_drone rejected with "Drone fleet config
-- unavailable") until this row exists. No other gameplay is affected
-- while the row is missing: 'droneFleet' is an OPTIONAL balance key
-- (OPTIONAL_BALANCE_KEYS) during rollout.
--
-- Values equal the previous hard-coded rules, so applying this migration
-- is a no-op for players:
--   purchase price = purchaseCostPerOwned × current fleet size
--   upgrade price  = <track>UpgradeCostPerLevel × current track level
--
-- Validator ranges (balanceValidator.ts BALANCE_VALIDATORS.droneFleet):
--   purchaseCostPerOwned / *UpgradeCostPerLevel: 0..1e12
--   maxFleetSize: integer 1..200, maxUpgradeLevel: integer 1..100
--
-- Idempotent: ON CONFLICT (key) DO NOTHING keeps any admin-tuned value.

BEGIN;

INSERT INTO game_config_balance (key, value, updated_at) VALUES
  ('droneFleet', '{
    "purchaseCostPerOwned": 2000,
    "maxFleetSize": 20,
    "maxUpgradeLevel": 5,
    "speedUpgradeCostPerLevel": 500,
    "capacityUpgradeCostPerLevel": 800,
    "fuelEfficiencyUpgradeCostPerLevel": 600
  }'::jsonb, now())
ON CONFLICT (key) DO NOTHING;

COMMIT;
