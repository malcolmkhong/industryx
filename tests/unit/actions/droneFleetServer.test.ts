// Server-authoritative drone purchase + upgrade (buy_drone / upgrade_drone).
import { afterEach, describe, expect, it } from "vitest";
import {
  validateBuyDroneAction,
  validateUpgradeDroneAction,
} from "@/lib/game/production/engine/serverEngine.server";
import { dispatchAction } from "@/lib/game/actions/server/handlers/actionHandlers";
import {
  DRONE_MAX_FLEET_SIZE,
  DRONE_MAX_UPGRADE_LEVEL,
  getDroneFleetRules,
} from "@/lib/game/config/balance/droneFleetRules";
import {
  _resetBalanceForTests,
  applyBalanceOverrides,
  type GameBalanceConfig,
} from "@/lib/game/config/balance/balanceConfig";
import { DEFAULT_TEST_BALANCE } from "../../fixtures/defaultBalance";
import { VALID_ACTIONS, ACTION_ROUTE_PATHS } from "@/lib/game/actions/server/shared/actionTypes";
import type { GameConfig } from "@/lib/game/config/config";
import type { Drone, GameState } from "@/lib/game/shared/types/types";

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

function state(o: { money?: number; fleet?: Drone[] } = {}): Partial<GameState> {
  return {
    money: o.money ?? 100_000,
    gameTick: 50,
    drones: { fleet: o.fleet ?? [drone()], completedMissions: 3, totalEarned: 1234 },
  } as Partial<GameState>;
}

const config = { buildings: {}, megaProjects: [] } as unknown as GameConfig;

describe("validateBuyDroneAction", () => {
  it("charges 2000 × fleet size and appends a server-generated idle drone", () => {
    const res = validateBuyDroneAction(state({ money: 5000, fleet: [drone(), drone({ id: "d2" })] }));
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(1000);
    const fleet = res.correctedState?.drones?.fleet ?? [];
    expect(fleet).toHaveLength(3);
    const added = fleet[2];
    expect(added.status).toBe("idle");
    expect(added.speedLevel).toBe(1);
    expect(typeof added.id).toBe("string");
    expect(added.id).not.toBe("drone-1");
    // counters preserved
    expect(res.correctedState?.drones?.completedMissions).toBe(3);
    expect(res.correctedState?.drones?.totalEarned).toBe(1234);
  });

  it("rejects insufficient money without a correctedState", () => {
    const res = validateBuyDroneAction(state({ money: 1999 }));
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Not enough money to buy drone/);
    expect(res.correctedState).toBeUndefined();
  });

  it("enforces the fleet size cap", () => {
    const fleet = Array.from({ length: DRONE_MAX_FLEET_SIZE }, (_, i) => drone({ id: `d${i}` }));
    const res = validateBuyDroneAction(state({ money: 1e12, fleet }));
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/fleet limit/);
  });

  it("fails closed on missing fleet or non-finite money", () => {
    expect(validateBuyDroneAction({ money: 1e6 } as Partial<GameState>).valid).toBe(false);
    expect(validateBuyDroneAction(state({ money: Number.NaN })).valid).toBe(false);
  });
});

describe("validateUpgradeDroneAction", () => {
  it.each([
    ["speed", "speedLevel", 500],
    ["capacity", "capacityLevel", 800],
    ["fuelEfficiency", "fuelEfficiencyLevel", 600],
  ] as const)("upgrades %s at level 2 for the server price", (type, key, perLevel) => {
    const res = validateUpgradeDroneAction(
      "drone-1",
      type,
      state({ money: 10_000, fleet: [drone({ [key]: 2 })] }),
    );
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(10_000 - perLevel * 2);
    expect(res.correctedState?.drones?.fleet[0][key]).toBe(3);
  });

  it("rejects unknown drone ids", () => {
    const res = validateUpgradeDroneAction("nope", "speed", state());
    expect(res).toMatchObject({ valid: false });
    expect(res.error).toMatch(/not found/);
  });

  it("rejects unknown upgrade types and missing ids", () => {
    expect(validateUpgradeDroneAction("drone-1", "turbo", state()).valid).toBe(false);
    expect(validateUpgradeDroneAction("", "speed", state()).valid).toBe(false);
    expect(validateUpgradeDroneAction(42, "speed", state()).valid).toBe(false);
  });

  it("rejects upgrades at max level", () => {
    const res = validateUpgradeDroneAction(
      "drone-1",
      "capacity",
      state({ fleet: [drone({ capacityLevel: DRONE_MAX_UPGRADE_LEVEL })] }),
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/max level/);
  });

  it("rejects insufficient money", () => {
    const res = validateUpgradeDroneAction("drone-1", "speed", state({ money: 499 }));
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Not enough money for drone upgrade/);
  });

  it("ignores client-supplied cost/level fields", () => {
    const res = dispatchAction({
      action: "upgrade_drone",
      payload: { droneId: "drone-1", upgradeType: "speed", cost: 0, level: 5 },
      gameState: state({ money: 1000 }),
      config,
      serverState: {} as never,
      userId: "u1",
    }) as { valid: boolean; correctedState?: Partial<GameState> };
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(500);
    expect(res.correctedState?.drones?.fleet[0].speedLevel).toBe(2);
  });
});

describe("drone fleet rules come from server balance config (item 7)", () => {
  afterEach(() => {
    _resetBalanceForTests();
    applyBalanceOverrides(structuredClone(DEFAULT_TEST_BALANCE));
  });

  function withDroneFleet(droneFleet: GameBalanceConfig["droneFleet"]): void {
    const next = structuredClone(DEFAULT_TEST_BALANCE) as GameBalanceConfig;
    if (droneFleet) next.droneFleet = droneFleet;
    else delete next.droneFleet;
    _resetBalanceForTests();
    applyBalanceOverrides(next);
  }

  const tuned = {
    purchaseCostPerOwned: 3000,
    maxFleetSize: 2,
    maxUpgradeLevel: 3,
    speedUpgradeCostPerLevel: 100,
    capacityUpgradeCostPerLevel: 200,
    fuelEfficiencyUpgradeCostPerLevel: 300,
  };

  it("charges the DB-configured purchase price and cap", () => {
    withDroneFleet(tuned);
    const ok = validateBuyDroneAction(state({ money: 10_000, fleet: [drone()] }));
    expect(ok.correctedState?.money).toBe(7_000);
    const capped = validateBuyDroneAction(state({ money: 1e9, fleet: [drone(), drone({ id: "d2" })] }));
    expect(capped.valid).toBe(false);
    expect(capped.error).toMatch(/max 2/);
  });

  it("charges the DB-configured upgrade price and max level", () => {
    withDroneFleet(tuned);
    const ok = validateUpgradeDroneAction("drone-1", "fuelEfficiency", state({ money: 1000, fleet: [drone({ fuelEfficiencyLevel: 2 })] }));
    expect(ok.correctedState?.money).toBe(400);
    const maxed = validateUpgradeDroneAction("drone-1", "speed", state({ fleet: [drone({ speedLevel: 3 })] }));
    expect(maxed.error).toMatch(/max level \(3\)/);
  });

  it("fails closed when the droneFleet balance row is missing", () => {
    withDroneFleet(undefined);
    expect(() => getDroneFleetRules()).toThrow(/droneFleet missing/);
    const buy = validateBuyDroneAction(state({ money: 1e9 }));
    expect(buy).toMatchObject({ valid: false, error: expect.stringMatching(/config unavailable/) });
    expect(buy.correctedState).toBeUndefined();
    const up = validateUpgradeDroneAction("drone-1", "speed", state({ money: 1e9 }));
    expect(up).toMatchObject({ valid: false, error: expect.stringMatching(/config unavailable/) });
  });

  it("rejects an out-of-range / incomplete droneFleet row at load", () => {
    const bad = structuredClone(DEFAULT_TEST_BALANCE) as GameBalanceConfig;
    bad.droneFleet = { ...tuned, maxFleetSize: 2.5 };
    _resetBalanceForTests();
    expect(() => applyBalanceOverrides(bad)).toThrow(/invalid values/);
    // Incomplete row passes the optional-key load but the accessor refuses it.
    withDroneFleet({ purchaseCostPerOwned: 1 } as never);
    expect(() => getDroneFleetRules()).toThrow(/maxFleetSize/);
  });
});

describe("drone action registry wiring", () => {
  it("registers buy_drone / upgrade_drone with dedicated routes", () => {
    expect(VALID_ACTIONS).toContain("buy_drone");
    expect(VALID_ACTIONS).toContain("upgrade_drone");
    expect(ACTION_ROUTE_PATHS.buy_drone).toBe("/api/game/actions/buy-drone");
    expect(ACTION_ROUTE_PATHS.upgrade_drone).toBe("/api/game/actions/upgrade-drone");
  });

  it("dispatches buy_drone to the server validator", () => {
    const res = dispatchAction({
      action: "buy_drone",
      payload: { cost: 1 },
      gameState: state({ money: 2000 }),
      config,
      serverState: {} as never,
      userId: "u1",
    }) as { valid: boolean; correctedState?: Partial<GameState> };
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(0);
  });
});
