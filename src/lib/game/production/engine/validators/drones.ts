// Server-authoritative drone validators (start mission + collect).
//
// T4: mission duration, fuel cost and rewards are resolved from a
// server-derived mission catalog (see generateDroneMissionsFromState with
// the server action config). Client payload values are never trusted.

import {
  applyStartDroneMissionMutation,
  applyCollectDroneMutation,
  sanitizeDroneReward,
  type DroneMissionReward,
} from "../mutators/drones";
import { verifyDroneRewardSeal } from "./droneRewardSeal.server";
import { getBalance } from "../../../config/balance/balanceConfig";
import type { DroneMission, ServerGameData } from "../../../shared/types/types";

export function validateStartDroneMissionAction(
  missionId: string,
  droneId: string,
  state: Partial<ServerGameData>,
  missionCatalog: readonly DroneMission[],
): {
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
} {
  if (!missionId || typeof missionId !== "string") {
    return { valid: false, error: "Missing missionId in payload" };
  }
  if (!droneId || typeof droneId !== "string") {
    return { valid: false, error: "Missing droneId in payload" };
  }

  const fleet = state.drones?.fleet ?? [];
  const drone = fleet.find((d) => d.id === droneId);
  if (!drone) {
    return { valid: false, error: `Drone "${droneId}" not found in fleet` };
  }
  if (drone.status !== "idle") {
    return {
      valid: false,
      error: `Drone is not idle (status: ${drone.status}). Wait for current mission to complete.`,
    };
  }

  if (!missionId.startsWith("drone-mission-")) {
    return {
      valid: false,
      error: `Invalid missionId format: "${missionId}"`,
    };
  }

  // Fail closed: the mission must exist in the server-derived catalog.
  const mission = missionCatalog.find((m) => m.id === missionId);
  if (!mission) {
    return {
      valid: false,
      error: `Unknown drone mission: "${missionId}"`,
    };
  }
  const fuel = mission.fuelCost;
  const baseTicks = mission.baseTicks;
  if (!Number.isFinite(fuel) || fuel < 0 || !Number.isFinite(baseTicks) || baseTicks <= 0) {
    return {
      valid: false,
      error: `Drone mission "${missionId}" has invalid server definition`,
    };
  }

  const fuelEfficiencyCoeff = getBalance().drone.fuelEfficiencyUpgradeCoeff;
  const fuelCost = Math.ceil(
    fuel / (1 + (drone.fuelEfficiencyLevel - 1) * fuelEfficiencyCoeff),
  );
  if (!Number.isFinite(fuelCost) || fuelCost < 0) {
    return {
      valid: false,
      error: `Computed fuelCost is non-finite (fuel=${fuel}, fuelEfficiencyLevel=${drone.fuelEfficiencyLevel})`,
    };
  }

  const money = state.money ?? 0;
  if (money < fuelCost) {
    return {
      valid: false,
      error: `Not enough money for drone fuel. Need $${fuelCost}, have $${Math.floor(money)}`,
    };
  }

  const speedCoeff = getBalance().drone.speedUpgradeCoeff;
  const deliveryTicks = Math.max(
    10,
    Math.floor(baseTicks / (1 + (drone.speedLevel - 1) * speedCoeff)),
  );
  if (!Number.isFinite(deliveryTicks) || deliveryTicks <= 0) {
    return {
      valid: false,
      error: `Computed deliveryTicks is non-finite (baseTicks=${baseTicks}, speedLevel=${drone.speedLevel})`,
    };
  }

  return {
    valid: true,
    correctedState: applyStartDroneMissionMutation(
      { droneId, missionId, fuelCost, deliveryTicks, drone, reward: mission.reward },
      state,
    ),
  };
}

const NO_REWARD: DroneMissionReward = { money: 0 };

export function validateCollectDroneAction(
  droneId: string,
  state: Partial<ServerGameData>,
  missionCatalog: readonly DroneMission[],
): {
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
} {
  if (!droneId || typeof droneId !== "string") {
    return { valid: false, error: "Missing droneId in payload" };
  }

  const fleet = state.drones?.fleet ?? [];
  const drone = fleet.find((d) => d.id === droneId);
  if (!drone) {
    return { valid: false, error: `Drone "${droneId}" not found in fleet` };
  }
  if (drone.status !== "delivering") {
    return {
      valid: false,
      error: `Drone is not delivering (status: ${drone.status}). Nothing to collect.`,
    };
  }

  const currentTick = state.gameTick ?? 0;
  if (currentTick < drone.missionEndTick) {
    return {
      valid: false,
      error: `Drone mission not yet complete. Ends at tick ${drone.missionEndTick}, current ${currentTick}.`,
    };
  }

  // Preferred source: the reward the SERVER snapshotted onto the drone when
  // the mission started (written only by applyStartDroneMissionMutation;
  // client sync cannot write `drones`). It is fixed at launch, so building
  // changes mid-flight neither raise nor erase the payout.
  //
  // Legacy fallback (drones launched before snapshots existed): resolve the
  // reward from the live server catalog by the persisted missionId. If that
  // mission can no longer be resolved, the drone is released with NO reward
  // rather than stranded in "delivering" — never paid from unverifiable data.
  // The snapshot is trusted only when its server HMAC seal verifies
  // (full_state is still client-writable on legacy save paths); an
  // unsealed / tampered snapshot is ignored, never paid.
  let reward: DroneMissionReward;
  const snapshot =
    drone.missionReward && typeof drone.missionReward === "object"
      ? sanitizeDroneReward(drone.missionReward)
      : null;
  if (
    snapshot &&
    typeof drone.missionId === "string" &&
    verifyDroneRewardSeal(
      {
        droneId: drone.id,
        missionId: drone.missionId,
        missionEndTick: drone.missionEndTick,
        reward: snapshot,
      },
      drone.missionRewardSeal,
    )
  ) {
    reward = snapshot;
  } else {
    const mission = drone.missionId
      ? missionCatalog.find((m) => m.id === drone.missionId)
      : undefined;
    reward = mission?.reward ?? NO_REWARD;
  }

  return {
    valid: true,
    correctedState: applyCollectDroneMutation({ droneId, drone, reward }, state),
  };
}
