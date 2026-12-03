// Server-authoritative mega projects (start_mega_project / contribute_mega_project).
import { describe, expect, it } from "vitest";
import {
  validateContributeMegaProjectAction,
  validateStartMegaProjectAction,
} from "@/lib/game/production/engine/serverEngine.server";
import { dispatchAction } from "@/lib/game/actions/server/handlers/actionHandlers";
import type { GameConfig } from "@/lib/game/config/config";
import type { GameState, MegaProject } from "@/lib/game/shared/types/types";

const def = {
  id: "spaceElevator",
  name: "Space Elevator",
  description: "",
  icon: "x",
  stages: [
    { name: "Foundation", requiredResources: [{ resource: "money", amount: 1000 }, { resource: "steel", amount: 50 }], timeRequired: 100 },
    { name: "Tether", requiredResources: [{ resource: "money", amount: 2000 }], timeRequired: 200 },
  ],
  bonus: { type: "transportMultiplier", description: "+50% transport", value: 0.5 },
  unlockRequirement: { buildings: 2, research: 1 },
};

const config = { buildings: {}, megaProjects: [def] } as unknown as GameConfig;

function project(o: Partial<MegaProject> = {}): MegaProject {
  return {
    type: "spaceElevator",
    name: "Space Elevator",
    description: "",
    icon: "x",
    // Persisted copy may be stale/tampered: costs come from config, not here.
    stages: [
      { name: "Foundation", requiredResources: [{ resource: "money", amount: 1 }], timeRequired: 1, completed: false },
      { name: "Tether", requiredResources: [{ resource: "money", amount: 1 }], timeRequired: 1, completed: false },
    ],
    currentStage: 0,
    progress: 0,
    active: false,
    completed: false,
    bonus: { type: "buildingCostReduction", description: "tampered", value: 0.99 },
    unlockRequirement: {},
    ...o,
  } as MegaProject;
}

function state(o: {
  money?: number;
  steel?: number;
  gameTick?: number;
  mp?: MegaProject;
  buildings?: number;
  research?: number;
} = {}): Partial<GameState> {
  return {
    money: o.money ?? 10_000,
    gameTick: o.gameTick ?? 500,
    resources: { steel: o.steel ?? 100 } as GameState["resources"],
    buildings: Array.from({ length: o.buildings ?? 5 }, (_, i) => ({ id: `b${i}`, type: "x" })) as GameState["buildings"],
    completedResearch: Array.from({ length: o.research ?? 3 }, (_, i) => `r${i}`),
    prestigeState: { totalPrestiges: 0 } as GameState["prestigeState"],
    megaProjects: [o.mp ?? project()],
  } as Partial<GameState>;
}

const mpOf = (s?: Partial<GameState>) => s?.megaProjects?.[0] as MegaProject;

describe("validateStartMegaProjectAction", () => {
  it("activates the project and records the stage start tick", () => {
    const res = validateStartMegaProjectAction("spaceElevator", state(), config);
    expect(res.valid).toBe(true);
    expect(mpOf(res.correctedState)).toMatchObject({ active: true, progress: 0, stageStartedTick: 500 });
    expect(res.correctedState?.money).toBeUndefined(); // no economy change on start
  });

  it("checks unlock requirements from server config", () => {
    expect(validateStartMegaProjectAction("spaceElevator", state({ buildings: 1 }), config).error).toMatch(/Need 2 buildings/);
    expect(validateStartMegaProjectAction("spaceElevator", state({ research: 0 }), config).error).toMatch(/Need 1 research/);
  });

  it("requires the whole first-stage requirement to start (config costs, not persisted copy)", () => {
    const noSteel = validateStartMegaProjectAction("spaceElevator", state({ steel: 49 }), config);
    expect(noSteel.valid).toBe(false);
    expect(noSteel.error).toMatch(/Not enough steel to start construction/);
    expect(noSteel.correctedState).toBeUndefined();

    const noMoney = validateStartMegaProjectAction("spaceElevator", state({ money: 999 }), config);
    expect(noMoney.valid).toBe(false);
    expect(noMoney.error).toMatch(/Not enough money/);

    const exact = validateStartMegaProjectAction("spaceElevator", state({ money: 1000, steel: 50 }), config);
    expect(exact.valid).toBe(true);
    expect(exact.correctedState?.money).toBeUndefined(); // still no deduction on start
  });

  it("rejects starting a project whose persisted stage state is inconsistent", () => {
    const res = validateStartMegaProjectAction("spaceElevator", state({ mp: project({ currentStage: 7 }) }), config);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/stage state is invalid/);
  });

  it("checks the current stage requirement when resuming an inactive project", () => {
    // Stage 1 (Tether) needs money 2000 only.
    const mp = project({ currentStage: 1, stages: project().stages.map((s, i) => ({ ...s, completed: i === 0 })) });
    expect(validateStartMegaProjectAction("spaceElevator", state({ mp, money: 1999, steel: 0 }), config).error).toMatch(
      /Not enough money/,
    );
    expect(validateStartMegaProjectAction("spaceElevator", state({ mp, money: 2000, steel: 0 }), config).valid).toBe(true);
  });

  it("rejects unknown ids, active/completed projects and missing config", () => {
    expect(validateStartMegaProjectAction("deathStar", state(), config).error).toMatch(/Unknown mega project/);
    expect(validateStartMegaProjectAction("spaceElevator", state({ mp: project({ active: true }) }), config).valid).toBe(false);
    expect(validateStartMegaProjectAction("spaceElevator", state({ mp: project({ completed: true }) }), config).valid).toBe(false);
    const empty = { buildings: {}, megaProjects: [] } as unknown as GameConfig;
    expect(validateStartMegaProjectAction("spaceElevator", state(), empty).error).toMatch(/config unavailable/);
  });
});

describe("validateContributeMegaProjectAction", () => {
  const active = (o: Partial<MegaProject> = {}) => project({ active: true, stageStartedTick: 400, ...o });

  it("only persists progress while construction time has not elapsed", () => {
    const res = validateContributeMegaProjectAction("spaceElevator", state({ mp: active(), gameTick: 450 }), config);
    expect(res.valid).toBe(true);
    expect(mpOf(res.correctedState).progress).toBeCloseTo(0.5);
    expect(mpOf(res.correctedState).currentStage).toBe(0);
    expect(res.correctedState?.money).toBeUndefined();
  });

  it("completes a stage with config costs once time elapsed", () => {
    const res = validateContributeMegaProjectAction("spaceElevator", state({ mp: active(), gameTick: 500 }), config);
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(9000);
    expect((res.correctedState?.resources as Record<string, number>).steel).toBe(50);
    const mp = mpOf(res.correctedState);
    expect(mp.currentStage).toBe(1);
    expect(mp.stages[0].completed).toBe(true);
    expect(mp.stageStartedTick).toBe(500);
    expect(mp.completed).toBe(false);
  });

  it("completes the project on the final stage with the config bonus", () => {
    const mp0 = active({
      currentStage: 1,
      stageStartedTick: 0,
      stages: project().stages.map((s, i) => ({ ...s, completed: i === 0 })),
    });
    const res = validateContributeMegaProjectAction("spaceElevator", state({ mp: mp0, gameTick: 300 }), config);
    expect(res.valid).toBe(true);
    const mp = mpOf(res.correctedState);
    expect(mp).toMatchObject({ completed: true, active: false });
    expect(mp.bonus).toEqual({ type: "transportMultiplier", description: "+50% transport", value: 0.5 });
    expect(res.correctedState?.money).toBe(8000);
  });

  it("rejects insufficient resources at completion time", () => {
    const res = validateContributeMegaProjectAction("spaceElevator", state({ mp: active(), steel: 10 }), config);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Not enough steel/);
    const poor = validateContributeMegaProjectAction("spaceElevator", state({ mp: active(), money: 999 }), config);
    expect(poor.error).toMatch(/Not enough money/);
  });

  it("starts the timer for legacy active projects without a start tick", () => {
    const res = validateContributeMegaProjectAction(
      "spaceElevator",
      state({ mp: project({ active: true }), gameTick: 900 }),
      config,
    );
    expect(res.valid).toBe(true);
    expect(mpOf(res.correctedState)).toMatchObject({ stageStartedTick: 900, progress: 0, currentStage: 0 });
    expect(res.correctedState?.money).toBeUndefined();
  });

  it("rejects inactive, completed and unknown projects", () => {
    expect(validateContributeMegaProjectAction("spaceElevator", state(), config).error).toMatch(/not active/);
    expect(validateContributeMegaProjectAction("spaceElevator", state({ mp: active({ completed: true }) }), config).valid).toBe(false);
    expect(validateContributeMegaProjectAction("nope", state(), config).valid).toBe(false);
    expect(validateContributeMegaProjectAction(undefined, state(), config).valid).toBe(false);
  });

  it("fails closed on invalid stage config", () => {
    const bad = {
      buildings: {},
      megaProjects: [{ ...def, stages: [{ name: "x", requiredResources: [], timeRequired: 0 }, def.stages[1]] }],
    } as unknown as GameConfig;
    const res = validateContributeMegaProjectAction("spaceElevator", state({ mp: active() }), bad);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/invalid stage config/);
  });

  it("requires the whole stage requirement on every contribute, not only at completion", () => {
    // Mid-construction (time not elapsed) with too little steel → rejected, no progress write.
    const noSteel = validateContributeMegaProjectAction(
      "spaceElevator",
      state({ mp: active(), gameTick: 450, steel: 49 }),
      config,
    );
    expect(noSteel.valid).toBe(false);
    expect(noSteel.error).toMatch(/Not enough steel to continue construction/);
    expect(noSteel.correctedState).toBeUndefined();

    const noMoney = validateContributeMegaProjectAction(
      "spaceElevator",
      state({ mp: active(), gameTick: 450, money: 999 }),
      config,
    );
    expect(noMoney.valid).toBe(false);
    expect(noMoney.error).toMatch(/Not enough money/);

    // Exactly the requirement is enough.
    const exact = validateContributeMegaProjectAction(
      "spaceElevator",
      state({ mp: active(), gameTick: 450, money: 1000, steel: 50 }),
      config,
    );
    expect(exact.valid).toBe(true);
  });

  it("checks materials before starting the timer for legacy active projects", () => {
    const res = validateContributeMegaProjectAction(
      "spaceElevator",
      state({ mp: project({ active: true }), gameTick: 900, steel: 0 }),
      config,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Not enough steel/);
  });

  it("is wired via dispatchAction", () => {
    const res = dispatchAction({
      action: "contribute_mega_project",
      payload: { projectType: "spaceElevator", progress: 1 },
      gameState: state({ mp: active(), gameTick: 401 }),
      config,
      serverState: {} as never,
      userId: "u1",
    }) as { valid: boolean; correctedState?: Partial<GameState> };
    expect(res.valid).toBe(true);
    expect(mpOf(res.correctedState).progress).toBeCloseTo(0.01);
  });
});
