// ============================================
// Drone fleet economy rules (purchase + upgrade).
//
// Server authority: prices and caps come from the DB-backed balance row
// `game_config_balance.droneFleet` (seeded by migration 102) through
// `getDroneFleetRules()`. `validators/droneFleet.ts` is the only code that
// enforces them; when the row is missing or invalid the drone buy/upgrade
// actions fail closed (SEC-002) — there is no code fallback on the server.
//
// The `DRONE_*` constants below are DISPLAY DEFAULTS ONLY for the client
// (button labels / disabled state before the server answers). They equal
// the seed values in migration 102 and are never used to charge a player.
// ============================================

import { getBalance } from "./balanceRuntime";
import type { GameBalanceConfig } from "./balanceTypes";
import { BALANCE_VALIDATORS } from "./balanceValidator";

export type DroneUpgradeType = "speed" | "capacity" | "fuelEfficiency";

export type DroneFleetRules = NonNullable<GameBalanceConfig["droneFleet"]>;

/** Display default: purchase price = this × current fleet size. */
export const DRONE_PURCHASE_COST_PER_OWNED = 2000;

/** Display default fleet cap. */
export const DRONE_MAX_FLEET_SIZE = 20;

/** Display default max level of any single drone upgrade track. */
export const DRONE_MAX_UPGRADE_LEVEL = 5;

/** Display default: upgrade price = per-level cost × current level. */
export const DRONE_UPGRADE_COST_PER_LEVEL: Readonly<Record<DroneUpgradeType, number>> = {
  speed: 500,
  capacity: 800,
  fuelEfficiency: 600,
};

/** Display defaults bundled as a rules object (client loading state only). */
export const DRONE_FLEET_DISPLAY_DEFAULTS: Readonly<DroneFleetRules> = {
  purchaseCostPerOwned: DRONE_PURCHASE_COST_PER_OWNED,
  maxFleetSize: DRONE_MAX_FLEET_SIZE,
  maxUpgradeLevel: DRONE_MAX_UPGRADE_LEVEL,
  speedUpgradeCostPerLevel: DRONE_UPGRADE_COST_PER_LEVEL.speed,
  capacityUpgradeCostPerLevel: DRONE_UPGRADE_COST_PER_LEVEL.capacity,
  fuelEfficiencyUpgradeCostPerLevel: DRONE_UPGRADE_COST_PER_LEVEL.fuelEfficiency,
};

/**
 * Client display rules: the server-published `balance.droneFleet` when the
 * config payload carries it; the bundled defaults only while the config is
 * still loading; otherwise `null` (prices unavailable — the server would
 * reject buy/upgrade anyway because it fails closed without the row).
 */
export function resolveDroneFleetDisplayRules(
  fromConfig: DroneFleetRules | undefined,
  configLoading: boolean,
): DroneFleetRules | null {
  if (fromConfig) return fromConfig;
  return configLoading ? DRONE_FLEET_DISPLAY_DEFAULTS : null;
}

export const DRONE_UPGRADE_LEVEL_KEY: Readonly<
  Record<DroneUpgradeType, "speedLevel" | "capacityLevel" | "fuelEfficiencyLevel">
> = {
  speed: "speedLevel",
  capacity: "capacityLevel",
  fuelEfficiency: "fuelEfficiencyLevel",
};

const UPGRADE_COST_FIELD: Readonly<
  Record<DroneUpgradeType, keyof DroneFleetRules>
> = {
  speed: "speedUpgradeCostPerLevel",
  capacity: "capacityUpgradeCostPerLevel",
  fuelEfficiency: "fuelEfficiencyUpgradeCostPerLevel",
};

const DRONE_FLEET_FIELDS: readonly (keyof DroneFleetRules)[] = [
  "purchaseCostPerOwned",
  "maxFleetSize",
  "maxUpgradeLevel",
  "speedUpgradeCostPerLevel",
  "capacityUpgradeCostPerLevel",
  "fuelEfficiencyUpgradeCostPerLevel",
];

export class DroneFleetConfigUnavailableError extends Error {
  constructor(reason: string) {
    super(`[droneFleetRules] drone fleet config unavailable: ${reason}`);
    this.name = "DroneFleetConfigUnavailableError";
  }
}

/**
 * Server-side drone fleet rules from the loaded balance config. Throws
 * `BalanceNotLoadedError` / `DroneFleetConfigUnavailableError` when the
 * balance is not loaded or the `droneFleet` row is missing, incomplete or
 * out of range. Callers MUST fail closed.
 */
export function getDroneFleetRules(): DroneFleetRules {
  const rules = getBalance().droneFleet;
  if (!rules || typeof rules !== "object") {
    throw new DroneFleetConfigUnavailableError(
      "game_config_balance.droneFleet missing (apply migration 102)",
    );
  }
  const validators = BALANCE_VALIDATORS.droneFleet;
  for (const field of DRONE_FLEET_FIELDS) {
    const check = validators[field](rules[field]);
    if (!check.ok) {
      throw new DroneFleetConfigUnavailableError(`droneFleet.${field}: ${check.reason}`);
    }
  }
  return rules;
}

export function isDroneUpgradeType(value: unknown): value is DroneUpgradeType {
  return value === "speed" || value === "capacity" || value === "fuelEfficiency";
}

/** Purchase price for the next drone. Server passes `getDroneFleetRules()`. */
export function droneBuyCost(fleetSize: number, rules?: DroneFleetRules): number {
  const perOwned = rules ? rules.purchaseCostPerOwned : DRONE_PURCHASE_COST_PER_OWNED;
  return perOwned * fleetSize;
}

/** Upgrade price for one track. Server passes `getDroneFleetRules()`. */
export function droneUpgradeCost(
  type: DroneUpgradeType,
  currentLevel: number,
  rules?: DroneFleetRules,
): number {
  const perLevel = rules ? rules[UPGRADE_COST_FIELD[type]] : DRONE_UPGRADE_COST_PER_LEVEL[type];
  return perLevel * currentLevel;
}
