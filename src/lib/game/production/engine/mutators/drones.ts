// Server-authoritative drone mutations (start mission + collect).
//
// Assumes validator verified: drone exists + correct status, mission end tick
// reached (for collect), mission/reward resolved from the server-derived
// mission catalog. Mutator THROWS on invariant violation (fail-closed per
// SEC-002).

import type { DroneMission, ServerGameData } from "../../../shared/types/types";
import { sealDroneReward } from "../validators/droneRewardSeal.server";

export interface StartDroneMissionMutationInput {
  droneId: string;
  missionId: string;
  fuelCost: number;
  deliveryTicks: number;
  drone: FleetDrone;
  /** Server-resolved reward, snapshotted onto the drone for collect. */
  reward: DroneMission["reward"];
}

type FleetDrone = NonNullable<ServerGameData["drones"]>["fleet"][number];

export function applyStartDroneMissionMutation(
  input: StartDroneMissionMutationInput,
  state: Partial<ServerGameData>,
): Partial<ServerGameData> {
  const { drone, missionId, fuelCost, deliveryTicks, reward } = input;
  const fleet = state.drones?.fleet ?? [];
  const money = state.money ?? 0;
  const currentTick = state.gameTick ?? 0;

  const missionEndTick = currentTick + deliveryTicks;
  const missionReward = sanitizeDroneReward(reward);
  const updatedDrone = {
    ...drone,
    status: "delivering" as const,
    missionEndTick,
    missionId,
    missionReward,
    missionRewardSeal: sealDroneReward({
      droneId: drone.id,
      missionId,
      missionEndTick,
      reward: missionReward,
    }),
  };
  const updatedFleet = fleet.map((d) => (d.id === drone.id ? updatedDrone : d));

  return {
    money: money - fuelCost,
    drones: {
      fleet: updatedFleet,
      completedMissions: state.drones?.completedMissions ?? 0,
      totalEarned: state.drones?.totalEarned ?? 0,
    },
  };
}

export type DroneMissionReward = DroneMission["reward"];

/**
 * Normalize a reward to finite, non-negative values (fail closed: any
 * malformed component becomes zero / is dropped). Used both when the
 * reward is snapshotted at mission start and again at collect, because a
 * persisted snapshot is JSONB read back from the database.
 */
export function sanitizeDroneReward(reward: unknown): DroneMissionReward {
  const r = (reward && typeof reward === "object" ? reward : {}) as Record<string, unknown>;
  const money = Number(r.money);
  const rp = Number(r.researchPoints);
  const resources = Array.isArray(r.resources)
    ? (r.resources as unknown[]).filter(
        (x): x is { resource: string; amount: number } =>
          !!x &&
          typeof x === "object" &&
          typeof (x as { resource?: unknown }).resource === "string" &&
          typeof (x as { amount?: unknown }).amount === "number" &&
          Number.isFinite((x as { amount: number }).amount) &&
          (x as { amount: number }).amount > 0,
      ).map((x) => ({ resource: x.resource, amount: x.amount }))
    : [];
  const out: DroneMissionReward = {
    money: Number.isFinite(money) && money > 0 ? money : 0,
  };
  if (Number.isFinite(rp) && rp > 0) out.researchPoints = Math.floor(rp);
  if (resources.length > 0) {
    out.resources = resources as NonNullable<DroneMissionReward["resources"]>;
  }
  return out;
}

export interface CollectDroneMutationInput {
  droneId: string;
  drone: FleetDrone;
  /** Server-resolved mission reward (T4: never from the client payload). */
  reward: DroneMissionReward;
}

export function applyCollectDroneMutation(
  input: CollectDroneMutationInput,
  state: Partial<ServerGameData>,
): Partial<ServerGameData> {
  const { drone } = input;

  // Defense-in-depth shape check on the server-resolved reward.
  const reward = sanitizeDroneReward(input.reward);
  const validMoney = reward.money;
  const validRp = reward.researchPoints ?? 0;
  const validResources = reward.resources ?? [];

  const currentResources = (state.resources ?? {}) as Record<string, number>;
  const currentCapacity = (state.resourceCapacity ?? {}) as Record<
    string,
    number
  >;
  const newResources: Record<string, number> = { ...currentResources };
  for (const r of validResources) {
    const cap = currentCapacity[r.resource] ?? Infinity;
    const current = newResources[r.resource] ?? 0;
    const proposed = current + r.amount;
    newResources[r.resource] = Math.min(proposed, cap);
  }

  const updatedDrone = {
    ...drone,
    status: "idle" as const,
    missionEndTick: 0,
    missionId: null,
    missionReward: null,
    missionRewardSeal: null,
  };
  const updatedFleet = (state.drones?.fleet ?? []).map((d) =>
    d.id === drone.id ? updatedDrone : d,
  );

  const money = state.money ?? 0;
  const totalMoneyEarned = state.totalMoneyEarned ?? 0;
  const researchPoints = state.researchPoints ?? 0;

  return {
    money: money + validMoney,
    totalMoneyEarned: totalMoneyEarned + validMoney,
    resources: newResources,
    researchPoints: researchPoints + validRp,
    drones: {
      fleet: updatedFleet,
      completedMissions: (state.drones?.completedMissions ?? 0) + 1,
      totalEarned: (state.drones?.totalEarned ?? 0) + validMoney,
    },
  };
}