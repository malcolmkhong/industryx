// Time-audit (area 4): drone mission timers and rewards. Server handlers
// previously accepted mission duration, fuel and reward values from the
// client payload (T4). They now resolve missions from a server-derived
// catalog (server game state buildings + server action config).

import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  getBalance: vi.fn(() => ({
    drone: {
      fuelEfficiencyUpgradeCoeff: 0.1,
      speedUpgradeCoeff: 0.1,
      difficultyPerFactoryPair: 0.5,
    },
  })),
}));

import {
  handleCollectDroneAction,
  handleStartDroneMissionAction,
} from "@/lib/game/actions/server/handlers/drones";
import type { GameConfig } from "@/lib/game/config/config";
import type { GameState } from "@/lib/game/shared/types/types";

// Server catalog for buildings [ironMine (extractor), smelter (factory)]:
//   drone-mission-ironMine-smelter: difficulty 1 -> fuel 80, baseTicks 100,
//   reward money 200*1 + 1*50 = 250, researchPoints 5.
const MISSION_ID = "drone-mission-ironMine-smelter";
const config = {
  buildings: {
    ironMine: { type: "ironMine", name: "Iron Mine", category: "extractor", tier: 1 },
    smelter: { type: "smelter", name: "Smelter", category: "factory", tier: 1 },
  },
} as unknown as GameConfig;

function state(
  status: "idle" | "delivering",
  missionEndTick = 0,
  missionId: string | null = null,
): Partial<GameState> {
  return {
    gameTick: 1_000,
    money: 500,
    totalMoneyEarned: 500,
    researchPoints: 0,
    resources: { iron: 0 },
    resourceCapacity: { iron: 100 },
    buildings: [{ type: "ironMine" }, { type: "smelter" }],
    drones: {
      fleet: [{ id: "d1", status, missionEndTick, missionId, speedLevel: 1, fuelEfficiencyLevel: 1 }],
      completedMissions: 0,
      totalEarned: 0,
    },
  } as unknown as Partial<GameState>;
}

describe("time-audit: drone timers", () => {
  it("collect is refused before missionEndTick (server gameTick)", () => {
    const r = handleCollectDroneAction(
      { droneId: "d1", rewardMoney: 10 },
      state("delivering", 1_001, MISSION_ID),
      config,
    );
    expect(r.valid).toBe(false);
  });

  it("missionEndTick is anchored on server gameTick", () => {
    const r = handleStartDroneMissionAction(
      { missionId: MISSION_ID, droneId: "d1", missionFuelCost: 10, missionBaseTicks: 60 },
      state("idle"),
      config,
    );
    const d = (r.correctedState as Partial<GameState>).drones!.fleet[0];
    // server baseTicks (100), not the payload's 60
    expect(d.missionEndTick).toBe(1_100);
  });

  // A3 (fixed by T4): duration/fuel come from the server catalog.
  it("A3: mission duration and fuel come from server config, not payload", () => {
    const r = handleStartDroneMissionAction(
      { missionId: MISSION_ID, droneId: "d1", missionFuelCost: 0, missionBaseTicks: 1 },
      state("idle"),
      config,
    );
    const cs = r.correctedState as Partial<GameState>;
    expect(cs.money).toBeLessThan(500);
    expect(cs.money).toBe(420);
    expect(cs.drones!.fleet[0].missionEndTick).toBeGreaterThan(1_010);
  });

  // A3 (fixed by T4): collect reward comes from the server catalog.
  it("A3: collect reward is bounded by server-side mission reward", () => {
    const r = handleCollectDroneAction(
      { droneId: "d1", rewardMoney: 1e12, rewardResearchPoints: 1e9 },
      state("delivering", 1_000, MISSION_ID),
      config,
    );
    expect(r.valid).toBe(true);
    const cs = r.correctedState as Partial<GameState>;
    expect(cs.money).toBeLessThan(1e6);
    expect(cs.money).toBe(750);
    expect(cs.researchPoints).toBe(5);
  });

  it("T4: unknown mission ids are rejected (fail closed)", () => {
    const r = handleStartDroneMissionAction(
      { missionId: "drone-mission-x", droneId: "d1", missionFuelCost: 0, missionBaseTicks: 1 },
      state("idle"),
      config,
    );
    expect(r.valid).toBe(false);
    expect(r.error).toContain("Unknown drone mission");
  });

  it("T4: collect of an unresolvable mission frees the drone with zero reward", () => {
    const r = handleCollectDroneAction(
      { droneId: "d1", rewardMoney: 1e12 },
      state("delivering", 1_000, "drone-mission-gone-gone"),
      config,
    );
    expect(r.valid).toBe(true);
    const cs = r.correctedState as Partial<GameState>;
    expect(cs.money).toBe(500);
    expect(cs.drones!.fleet[0].status).toBe("idle");
  });
});
