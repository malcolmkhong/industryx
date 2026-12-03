// Server-authoritative drone fleet validators (buy + upgrade).
//
// Costs and limits come exclusively from the DB-backed balance row
// `game_config_balance.droneFleet` (`getDroneFleetRules()`); client
// payloads carry identifiers only. Missing / invalid config fails closed.

import {
  DRONE_UPGRADE_LEVEL_KEY,
  droneBuyCost,
  droneUpgradeCost,
  getDroneFleetRules,
  isDroneUpgradeType,
  type DroneFleetRules,
} from "../../../config/balance/droneFleetRules";
import type { ServerGameData } from "../../../shared/types/types";
import { applyBuyDroneMutation, applyUpgradeDroneMutation } from "../mutators/droneFleet";

interface DroneFleetResult {
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
}

const CONFIG_UNAVAILABLE: DroneFleetResult = {
  valid: false,
  error: "Drone fleet config unavailable — try again later",
};

function loadRules(): DroneFleetRules | null {
  try {
    return getDroneFleetRules();
  } catch (err) {
    console.error("[droneFleet] rules unavailable:", err instanceof Error ? err.message : err);
    return null;
  }
}

function readMoney(state: Partial<ServerGameData>): number | null {
  const money = state.money;
  return typeof money === "number" && Number.isFinite(money) ? money : null;
}

export function validateBuyDroneAction(state: Partial<ServerGameData>): DroneFleetResult {
  const fleet = state.drones?.fleet;
  if (!Array.isArray(fleet)) {
    return { valid: false, error: "Drone fleet unavailable in server state" };
  }
  const rules = loadRules();
  if (!rules) return CONFIG_UNAVAILABLE;

  if (fleet.length >= rules.maxFleetSize) {
    return {
      valid: false,
      error: `Drone fleet limit reached (max ${rules.maxFleetSize})`,
    };
  }

  const money = readMoney(state);
  if (money === null) {
    return { valid: false, error: "Server money is invalid" };
  }

  const cost = droneBuyCost(fleet.length, rules);
  if (!Number.isFinite(cost) || cost < 0) {
    return { valid: false, error: "Computed drone cost is invalid" };
  }
  if (money < cost) {
    return {
      valid: false,
      error: `Not enough money to buy drone. Need $${cost}, have $${Math.floor(money)}`,
    };
  }

  return { valid: true, correctedState: applyBuyDroneMutation({ cost }, state) };
}

export function validateUpgradeDroneAction(
  droneId: unknown,
  upgradeType: unknown,
  state: Partial<ServerGameData>,
): DroneFleetResult {
  if (typeof droneId !== "string" || !droneId) {
    return { valid: false, error: "Missing droneId in payload" };
  }
  if (!isDroneUpgradeType(upgradeType)) {
    return { valid: false, error: `Unknown drone upgrade type: "${String(upgradeType)}"` };
  }

  const drone = (state.drones?.fleet ?? []).find((d) => d.id === droneId);
  if (!drone) {
    return { valid: false, error: `Drone "${droneId}" not found in fleet` };
  }

  const rules = loadRules();
  if (!rules) return CONFIG_UNAVAILABLE;

  const currentLevel = drone[DRONE_UPGRADE_LEVEL_KEY[upgradeType]];
  if (!Number.isInteger(currentLevel) || currentLevel < 1) {
    return { valid: false, error: "Drone upgrade level is invalid" };
  }
  if (currentLevel >= rules.maxUpgradeLevel) {
    return {
      valid: false,
      error: `Drone upgrade already at max level (${rules.maxUpgradeLevel})`,
    };
  }

  const money = readMoney(state);
  if (money === null) {
    return { valid: false, error: "Server money is invalid" };
  }
  const cost = droneUpgradeCost(upgradeType, currentLevel, rules);
  if (!Number.isFinite(cost) || cost < 0) {
    return { valid: false, error: "Computed drone upgrade cost is invalid" };
  }
  if (money < cost) {
    return {
      valid: false,
      error: `Not enough money for drone upgrade. Need $${cost}, have $${Math.floor(money)}`,
    };
  }

  return {
    valid: true,
    correctedState: applyUpgradeDroneMutation({ droneId, upgradeType, cost }, state),
  };
}
