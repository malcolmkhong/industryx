// Client wiring for server-authoritative drones, blueprint load, mega
// projects and the disabled save import. The client must call the server
// action, apply only the server's corrected state, and never mutate the
// economy on rejection.
import { beforeEach, describe, expect, it, vi } from "vitest";

const validateActionWithServer = vi.hoisted(() => vi.fn());
vi.mock("@/lib/game/actions/client/actionValidator", () => ({ validateActionWithServer }));
vi.mock("@/lib/game/audio/soundEngine", () => ({ soundEngine: { play: vi.fn() } }));

import {
  createDroneActions,
  _resetDroneCollectStateForTests,
} from "@/lib/game/state/store-actions/drones/dronesActions";
import { createBlueprintActions } from "@/lib/game/state/store-actions/blueprints";
import { createMegaProjectActions } from "@/lib/game/state/store-actions/megaProjects";
import { validateImportSave } from "@/lib/game/actions/client/serverActions";
import { hasCollectableDrone } from "@/lib/hooks/page/useDroneAutoCollect";
import type { Drone } from "@/lib/game/shared/types/types";

type Store = Record<string, unknown> & {
  money: number;
  notifications: Array<{ type: string; message: string }>;
};

function makeStore(initial: Record<string, unknown>) {
  const store: Store = {
    money: 0,
    notifications: [],
    ...initial,
  } as Store;
  store.addNotification = (type: string, message: string) => {
    store.notifications.push({ type, message });
  };
  const set = (patch: Record<string, unknown>) => Object.assign(store, patch);
  const get = () => store;
  return { store, set: set as never, get: get as never };
}

function drone(o: Partial<Drone> = {}): Drone {
  return {
    id: "d1",
    status: "idle",
    missionEndTick: 0,
    missionId: null,
    speedLevel: 1,
    capacityLevel: 1,
    fuelEfficiencyLevel: 1,
    ...o,
  };
}

beforeEach(() => {
  validateActionWithServer.mockReset();
  _resetDroneCollectStateForTests();
});

describe("drone client actions", () => {
  it("buyDrone calls buy_drone and applies the server fleet + money", async () => {
    const { store, set, get } = makeStore({
      money: 5000,
      drones: { fleet: [drone()], completedMissions: 0, totalEarned: 0 },
    });
    const serverDrones = { fleet: [drone(), drone({ id: "srv-2" })], completedMissions: 0, totalEarned: 0 };
    validateActionWithServer.mockResolvedValue({ approved: true, correctedState: { money: 3000, drones: serverDrones } });

    await createDroneActions(set, get).buyDrone();

    expect(validateActionWithServer).toHaveBeenCalledWith("buy_drone", {}, expect.any(String));
    expect(store.money).toBe(3000);
    expect(store.drones).toEqual(serverDrones);
  });

  it("buyDrone leaves money/fleet untouched on rejection", async () => {
    const initialDrones = { fleet: [drone()], completedMissions: 0, totalEarned: 0 };
    const { store, set, get } = makeStore({ money: 5000, drones: initialDrones });
    validateActionWithServer.mockResolvedValue({ approved: false, error: "Not enough money to buy drone. Need $2000" });

    await createDroneActions(set, get).buyDrone();

    expect(store.money).toBe(5000);
    expect(store.drones).toBe(initialDrones);
    expect(store.notifications.at(-1)?.type).toBe("error");
  });

  it("buyDrone does not invent state when the server omits drones", async () => {
    const initialDrones = { fleet: [drone()], completedMissions: 0, totalEarned: 0 };
    const { store, set, get } = makeStore({ money: 5000, drones: initialDrones });
    validateActionWithServer.mockResolvedValue({ approved: true, correctedState: { money: 3000 } });

    await createDroneActions(set, get).buyDrone();

    expect(store.money).toBe(5000);
    expect(store.drones).toBe(initialDrones);
  });

  it("upgradeDrone sends identifiers only and applies the server result", async () => {
    const { store, set, get } = makeStore({
      money: 1000,
      drones: { fleet: [drone()], completedMissions: 0, totalEarned: 0 },
    });
    const serverDrones = { fleet: [drone({ speedLevel: 2 })], completedMissions: 0, totalEarned: 0 };
    validateActionWithServer.mockResolvedValue({ approved: true, correctedState: { money: 500, drones: serverDrones } });

    await createDroneActions(set, get).upgradeDrone("d1", "speed");

    expect(validateActionWithServer).toHaveBeenCalledWith(
      "upgrade_drone",
      { droneId: "d1", upgradeType: "speed" },
      expect.any(String),
    );
    expect(store.money).toBe(500);
    expect((store.drones as { fleet: Drone[] }).fleet[0].speedLevel).toBe(2);
  });

  it("upgradeDrone rejection keeps local state", async () => {
    const initialDrones = { fleet: [drone()], completedMissions: 0, totalEarned: 0 };
    const { store, set, get } = makeStore({ money: 1000, drones: initialDrones });
    validateActionWithServer.mockResolvedValue({ approved: false, error: "Drone upgrade already at max level (5)" });

    await createDroneActions(set, get).upgradeDrone("d1", "speed");

    expect(store.money).toBe(1000);
    expect(store.drones).toBe(initialDrones);
  });

  it("collectCompletedDrones sends collect_drone for finished missions and credits server rewards", async () => {
    const { store, set, get } = makeStore({
      money: 100,
      gameTick: 200,
      researchPoints: 0,
      totalMoneyEarned: 0,
      resources: {},
      drones: {
        fleet: [
          drone({ id: "done", status: "delivering", missionEndTick: 150, missionId: "m" }),
          drone({ id: "busy", status: "delivering", missionEndTick: 250, missionId: "m" }),
        ],
        completedMissions: 0,
        totalEarned: 0,
      },
    });
    const serverDrones = {
      fleet: [drone({ id: "done" }), drone({ id: "busy", status: "delivering", missionEndTick: 250 })],
      completedMissions: 1,
      totalEarned: 40,
    };
    validateActionWithServer.mockResolvedValue({
      approved: true,
      correctedState: { money: 140, totalMoneyEarned: 40, researchPoints: 2, resources: { iron: 5 }, drones: serverDrones },
    });

    await createDroneActions(set, get).collectCompletedDrones();

    expect(validateActionWithServer).toHaveBeenCalledTimes(1);
    expect(validateActionWithServer).toHaveBeenCalledWith("collect_drone", { droneId: "done" }, expect.any(String));
    expect(store.money).toBe(140);
    expect(store.researchPoints).toBe(2);
    expect(store.drones).toEqual(serverDrones);
  });

  it("collect rejection credits nothing and backs off", async () => {
    const initialDrones = {
      fleet: [drone({ status: "delivering", missionEndTick: 10, missionId: "m" })],
      completedMissions: 0,
      totalEarned: 0,
    };
    const { store, set, get } = makeStore({ money: 100, gameTick: 20, drones: initialDrones });
    validateActionWithServer.mockResolvedValue({ approved: false, error: "Drone mission not yet complete." });
    const actions = createDroneActions(set, get);

    expect(await actions.collectDrone("d1")).toBe(false);
    expect(await actions.collectDrone("d1")).toBe(false); // throttled, no second request
    expect(validateActionWithServer).toHaveBeenCalledTimes(1);
    expect(store.money).toBe(100);
    expect(store.drones).toBe(initialDrones);
  });

  it("hasCollectableDrone only fires for missions ended by the applied server tick", () => {
    const fleet = [drone({ status: "delivering", missionEndTick: 100 })];
    expect(hasCollectableDrone({ gameTick: 99, drones: { fleet } })).toBe(false);
    expect(hasCollectableDrone({ gameTick: 100, drones: { fleet } })).toBe(true);
    expect(hasCollectableDrone({ gameTick: 100, drones: { fleet: [drone()] } })).toBe(false);
  });
});

describe("blueprint load client action", () => {
  const blueprint = {
    id: "bp1",
    name: "Base",
    buildings: [{ type: "ironMine", count: 2 }],
    transportLines: [],
    savedAt: 0,
    shared: false,
    likes: 0,
  };

  it("sends {type,count} targets to load_blueprint and applies the corrected state", async () => {
    const { store, set, get } = makeStore({
      money: 1000,
      buildings: [],
      resources: {},
      stats: { factoriesBuilt: 0 },
      blueprints: [blueprint],
    });
    const serverBuildings = [{ id: "s1", type: "ironMine" }, { id: "s2", type: "ironMine" }];
    validateActionWithServer.mockResolvedValue({
      approved: true,
      correctedState: { money: 700, buildings: serverBuildings, resources: { iron: 0 }, stats: { factoriesBuilt: 2 } },
    });

    await createBlueprintActions(set, get).loadBlueprint("bp1");

    expect(validateActionWithServer).toHaveBeenCalledWith(
      "load_blueprint",
      { buildings: [{ type: "ironMine", count: 2 }] },
      expect.any(String),
    );
    expect(store.money).toBe(700);
    expect(store.buildings).toEqual(serverBuildings);
    expect(store.stats).toEqual({ factoriesBuilt: 2 });
  });

  it("does not spend money or add buildings when the server rejects", async () => {
    const { store, set, get } = makeStore({
      money: 1000,
      buildings: [],
      resources: {},
      stats: { factoriesBuilt: 0 },
      blueprints: [blueprint],
    });
    validateActionWithServer.mockResolvedValue({ approved: false, error: "Not enough money" });

    await createBlueprintActions(set, get).loadBlueprint("bp1");

    expect(store.money).toBe(1000);
    expect(store.buildings).toEqual([]);
    expect(store.notifications.at(-1)?.type).toBe("error");
  });
});

describe("mega project client actions", () => {
  const baseProject = {
    type: "spaceElevator",
    name: "Space Elevator",
    stages: [{ name: "Foundation", requiredResources: [], timeRequired: 10, completed: false }],
    currentStage: 0,
    progress: 0,
    active: false,
    completed: false,
    bonus: { type: "transportMultiplier", description: "", value: 0.5 },
    unlockRequirement: {},
  };

  it("startMegaProject only activates via the server result", async () => {
    const { store, set, get } = makeStore({
      megaProjects: [baseProject],
      buildings: [],
      completedResearch: [],
      prestigeState: { totalPrestiges: 0 },
    });
    validateActionWithServer.mockResolvedValueOnce({ approved: false, error: "Need 2 buildings! Have 0" });
    await createMegaProjectActions(set, get).startMegaProject("spaceElevator" as never);
    expect((store.megaProjects as typeof baseProject[])[0].active).toBe(false);

    const serverProjects = [{ ...baseProject, active: true, stageStartedTick: 5 }];
    validateActionWithServer.mockResolvedValueOnce({ approved: true, correctedState: { megaProjects: serverProjects } });
    await createMegaProjectActions(set, get).startMegaProject("spaceElevator" as never);
    expect(validateActionWithServer).toHaveBeenLastCalledWith(
      "start_mega_project",
      { projectType: "spaceElevator" },
      expect.any(String),
    );
    expect(store.megaProjects).toEqual(serverProjects);
  });

  it("startMegaProject pre-checks stage materials before calling the server", async () => {
    const needsSteel = {
      ...baseProject,
      stages: [{ name: "Foundation", requiredResources: [{ resource: "steel", amount: 50 }], timeRequired: 10, completed: false }],
    };
    const { store, set, get } = makeStore({
      megaProjects: [needsSteel],
      buildings: [],
      completedResearch: [],
      prestigeState: { totalPrestiges: 0 },
      money: 0,
      resources: { steel: 10 },
    });
    validateActionWithServer.mockClear();

    await createMegaProjectActions(set, get).startMegaProject("spaceElevator" as never);

    expect(validateActionWithServer).not.toHaveBeenCalled();
    expect(store.notifications.at(-1)?.message ?? "").toContain("Not enough steel");
  });

  it("contributeToMegaProject applies server money/resources/projects", async () => {
    const active = { ...baseProject, active: true, stageStartedTick: 0 };
    const { store, set, get } = makeStore({ money: 5000, resources: { steel: 10 }, megaProjects: [active] });
    const done = { ...active, active: false, completed: true, progress: 1 };
    validateActionWithServer.mockResolvedValue({
      approved: true,
      correctedState: { money: 4000, resources: { steel: 0 }, megaProjects: [done] },
    });

    await createMegaProjectActions(set, get).contributeToMegaProject("spaceElevator" as never);

    expect(validateActionWithServer).toHaveBeenCalledWith(
      "contribute_mega_project",
      { projectType: "spaceElevator" },
      expect.any(String),
    );
    expect(store.money).toBe(4000);
    expect(store.megaProjects).toEqual([done]);
    expect(store.notifications.at(-1)?.type).toBe("success");
  });

  it("contributeToMegaProject rejection leaves economy untouched", async () => {
    const active = { ...baseProject, active: true, stageStartedTick: 0 };
    const { store, set, get } = makeStore({ money: 5000, resources: { steel: 10 }, megaProjects: [active] });
    validateActionWithServer.mockResolvedValue({ approved: false, error: "Not enough steel" });

    await createMegaProjectActions(set, get).contributeToMegaProject("spaceElevator" as never);

    expect(store.money).toBe(5000);
    expect(store.megaProjects).toEqual([active]);
  });
});

describe("save import", () => {
  it("is disabled: fails closed with a clear message and makes no request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const res = await validateImportSave({ money: 1e12 });
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Save import is disabled/);
    expect(res.violations).toEqual(["SAVE_IMPORT_DISABLED"]);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
