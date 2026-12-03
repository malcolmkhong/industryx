// Server-authoritative drone fleet mutations (buy + upgrade).
//
// Assumes `validators/droneFleet.ts` already verified affordability,
// fleet-size cap, drone existence and the upgrade level cap. Costs are
// computed by the validator from server-owned rules, never the payload.

import {
  DRONE_UPGRADE_LEVEL_KEY,
  type DroneUpgradeType,
} from "../../../config/balance/droneFleetRules";
import type { Drone, ServerGameData } from "../../../shared/types/types";
import { generateDroneId } from "../ids";

type DroneSummary = NonNullable<ServerGameData["drones"]>;

function droneSummary(state: Partial<ServerGameData>, fleet: Drone[]): DroneSummary {
  return {
    fleet,
    completedMissions: state.drones?.completedMissions ?? 0,
    totalEarned: state.drones?.totalEarned ?? 0,
  };
}

export function applyBuyDroneMutation(
  input: { cost: number },
  state: Partial<ServerGameData>,
): Partial<ServerGameData> {
  const fleet = state.drones?.fleet ?? [];
  const newDrone: Drone = {
    id: generateDroneId(),
    status: "idle",
    missionEndTick: 0,
    missionId: null,
    speedLevel: 1,
    capacityLevel: 1,
    fuelEfficiencyLevel: 1,
  };
  return {
    money: (state.money ?? 0) - input.cost,
    drones: droneSummary(state, [...fleet, newDrone]),
  };
}

export function applyUpgradeDroneMutation(
  input: { droneId: string; upgradeType: DroneUpgradeType; cost: number },
  state: Partial<ServerGameData>,
): Partial<ServerGameData> {
  const levelKey = DRONE_UPGRADE_LEVEL_KEY[input.upgradeType];
  const fleet = (state.drones?.fleet ?? []).map((d) =>
    d.id === input.droneId ? { ...d, [levelKey]: d[levelKey] + 1 } : d,
  );
  return {
    money: (state.money ?? 0) - input.cost,
    drones: droneSummary(state, fleet),
  };
}
