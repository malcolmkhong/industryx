// Items 2 & 8: the drone mission reward is snapshotted (and HMAC-sealed)
// server-side at mission start; collect pays the snapshot, so a mission
// that no longer exists still pays and building changes mid-flight do not
// shift the payout. Forged / unsealed snapshots are never paid.
import { describe, expect, it } from "vitest";
import {
  validateCollectDroneAction,
  validateStartDroneMissionAction,
} from "@/lib/game/production/engine/serverEngine.server";
import { sealDroneReward } from "@/lib/game/production/engine/validators/droneRewardSeal.server";
import type { Drone, DroneMission, GameState } from "@/lib/game/shared/types/types";

const MISSION_ID = "drone-mission-ironMine-smelter";

function drone(o: Partial<Drone> = {}): Drone {
  return {
    id: "drone-1",
    status: "idle",
    missionEndTick: 0,
    missionId: null,
    speedLevel: 1,
    capacityLevel: 1,
    fuelEfficiencyLevel: 1,
    ...o,
  };
}

function state(fleet: Drone[], gameTick = 100): Partial<GameState> {
  return {
    money: 10_000,
    totalMoneyEarned: 0,
    researchPoints: 0,
    gameTick,
    resources: {} as GameState["resources"],
    drones: { fleet, completedMissions: 0, totalEarned: 0 },
  } as Partial<GameState>;
}

function mission(reward: DroneMission["reward"]): DroneMission {
  return { id: MISSION_ID, fromBuilding: "A", toBuilding: "B", reward, fuelCost: 50, baseTicks: 60 };
}

function launch(reward: DroneMission["reward"]): Drone {
  const res = validateStartDroneMissionAction(MISSION_ID, "drone-1", state([drone()]), [mission(reward)]);
  expect(res.valid).toBe(true);
  return res.correctedState!.drones!.fleet[0];
}

describe("drone mission reward snapshot", () => {
  it("start snapshots + seals the server reward onto the drone", () => {
    const launched = launch({ money: 700, researchPoints: 12 });
    expect(launched.status).toBe("delivering");
    expect(launched.missionReward).toEqual({ money: 700, researchPoints: 12 });
    expect(launched.missionRewardSeal).toMatch(/^[a-f0-9]{64}$/);
  });

  it("collect pays the snapshot even when the mission is gone from the catalog (item 2)", () => {
    const launched = launch({ money: 700, researchPoints: 12 });
    const res = validateCollectDroneAction("drone-1", state([launched], 10_000), []);
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(10_700);
    expect(res.correctedState?.researchPoints).toBe(12);
    const released = res.correctedState!.drones!.fleet[0];
    expect(released).toMatchObject({ status: "idle", missionId: null, missionReward: null, missionRewardSeal: null });
  });

  it("collect ignores a changed catalog reward (item 8: no shift with buildings)", () => {
    const launched = launch({ money: 700 });
    const res = validateCollectDroneAction(
      "drone-1",
      state([launched], 10_000),
      [mission({ money: 99_999 })],
    );
    expect(res.correctedState?.money).toBe(10_700);
  });

  it("a tampered snapshot is not paid; falls back to the live catalog", () => {
    const launched = launch({ money: 700 });
    const forged = { ...launched, missionReward: { money: 1e9 } };
    const res = validateCollectDroneAction("drone-1", state([forged], 10_000), [mission({ money: 300 })]);
    expect(res.correctedState?.money).toBe(10_300);
  });

  it("a snapshot without a valid seal pays nothing when the mission is gone", () => {
    const forged = drone({
      status: "delivering",
      missionId: MISSION_ID,
      missionEndTick: 50,
      missionReward: { money: 1e9 },
      missionRewardSeal: "0".repeat(64),
    });
    const res = validateCollectDroneAction("drone-1", state([forged], 100), []);
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(10_000);
  });

  it("a seal bound to another end tick does not verify (replay guard)", () => {
    const reward = { money: 700 };
    const seal = sealDroneReward({ droneId: "drone-1", missionId: MISSION_ID, missionEndTick: 160, reward });
    const moved = drone({
      status: "delivering",
      missionId: MISSION_ID,
      missionEndTick: 50,
      missionReward: reward,
      missionRewardSeal: seal,
    });
    const res = validateCollectDroneAction("drone-1", state([moved], 100), []);
    expect(res.correctedState?.money).toBe(10_000);
  });

  it("legacy in-flight drone without snapshot keeps the catalog fallback", () => {
    const legacy = drone({ status: "delivering", missionId: MISSION_ID, missionEndTick: 50 });
    const paid = validateCollectDroneAction("drone-1", state([legacy], 100), [mission({ money: 400 })]);
    expect(paid.correctedState?.money).toBe(10_400);
    const gone = validateCollectDroneAction("drone-1", state([legacy], 100), []);
    expect(gone.valid).toBe(true);
    expect(gone.correctedState?.money).toBe(10_000);
  });

  it("non-finite snapshot values are sanitized before sealing and paying", () => {
    const launched = launch({ money: Number.NaN, researchPoints: -5 } as DroneMission["reward"]);
    expect(launched.missionReward).toEqual({ money: 0 });
    const res = validateCollectDroneAction("drone-1", state([launched], 10_000), []);
    expect(res.correctedState?.money).toBe(10_000);
    expect(Number.isFinite(res.correctedState?.money)).toBe(true);
  });
});
