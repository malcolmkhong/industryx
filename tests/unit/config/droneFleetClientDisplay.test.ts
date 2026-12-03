/**
 * tests/unit/config/droneFleetClientDisplay.test.ts
 *
 * The drone panel shows prices published by the server in the client
 * config payload (`balance.droneFleet`). Bundled constants are used only
 * while the config is still loading; otherwise prices show as unavailable.
 */

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/db/access", () => ({ getDbClient: () => null }));
vi.mock("@/lib/db/infra/gameConfigCache.server", () => ({
  getCachedGameConfig: async () => null,
  setCachedGameConfig: async () => {},
}));

import { toClientDroneFleet } from "@/lib/db/config/serverConfigFetcher";
import {
  DRONE_FLEET_DISPLAY_DEFAULTS,
  droneBuyCost,
  droneUpgradeCost,
  resolveDroneFleetDisplayRules,
} from "@/lib/game/config/balance/droneFleetRules";

const LIVE = {
  purchaseCostPerOwned: 3500,
  maxFleetSize: 12,
  maxUpgradeLevel: 8,
  speedUpgradeCostPerLevel: 700,
  capacityUpgradeCostPerLevel: 900,
  fuelEfficiencyUpgradeCostPerLevel: 650,
};

describe("toClientDroneFleet", () => {
  it("exposes a fully valid droneFleet row", () => {
    expect(toClientDroneFleet({ ...LIVE, extra: "ignored" })).toEqual(LIVE);
  });

  it("withholds the row when any field is missing or invalid", () => {
    const { maxFleetSize: _omit, ...missing } = LIVE;
    expect(toClientDroneFleet(missing)).toBeNull();
    expect(toClientDroneFleet({ ...LIVE, maxFleetSize: 0 })).toBeNull();
    expect(toClientDroneFleet({ ...LIVE, purchaseCostPerOwned: Number.NaN })).toBeNull();
    expect(toClientDroneFleet({ ...LIVE, speedUpgradeCostPerLevel: "700" })).toBeNull();
    expect(toClientDroneFleet(null)).toBeNull();
  });
});

describe("resolveDroneFleetDisplayRules", () => {
  it("prefers the server-published rules", () => {
    const rules = resolveDroneFleetDisplayRules(LIVE, false);
    expect(rules).toEqual(LIVE);
    expect(droneBuyCost(2, rules!)).toBe(7000);
    expect(droneUpgradeCost("capacity", 3, rules!)).toBe(2700);
  });

  it("uses bundled defaults only while the config is loading", () => {
    expect(resolveDroneFleetDisplayRules(undefined, true)).toEqual(DRONE_FLEET_DISPLAY_DEFAULTS);
  });

  it("reports prices unavailable once loaded without the row", () => {
    expect(resolveDroneFleetDisplayRules(undefined, false)).toBeNull();
  });
});
