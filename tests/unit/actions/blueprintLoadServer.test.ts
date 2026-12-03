// Server-authoritative blueprint load (load_blueprint).
import { describe, expect, it } from "vitest";
import { validateLoadBlueprintAction } from "@/lib/game/production/engine/serverEngine.server";
import {
  BLUEPRINT_LOAD_MAX_BUILDS,
  BLUEPRINT_LOAD_MAX_ENTRIES,
} from "@/lib/game/production/engine/validators/blueprint";
import { dispatchAction } from "@/lib/game/actions/server/handlers/actionHandlers";
import type { GameConfig } from "@/lib/game/config/config";
import type { BuildingInstance, GameState } from "@/lib/game/shared/types/types";

const config = {
  buildings: {
    ironMine: {
      type: "ironMine",
      name: "Iron Mine",
      baseCost: [{ resource: "money", amount: 100 }],
      costMultiplier: 2,
    },
    smelter: {
      type: "smelter",
      name: "Smelter",
      baseCost: [
        { resource: "money", amount: 300 },
        { resource: "iron", amount: 10 },
      ],
      costMultiplier: 1,
    },
    lab: {
      type: "lab",
      name: "Lab",
      baseCost: [{ resource: "money", amount: 50 }],
      costMultiplier: 1,
      unlockRequirement: { research: "science" },
    },
  },
  megaProjects: [],
} as unknown as GameConfig;

function building(type: string, id: string): BuildingInstance {
  return { id, type, level: 1, active: true, efficiency: 1, placedAt: 0 } as BuildingInstance;
}

function state(o: { money?: number; buildings?: BuildingInstance[]; iron?: number } = {}): Partial<GameState> {
  return {
    money: o.money ?? 10_000,
    gameTick: 77,
    buildings: o.buildings ?? [],
    resources: { iron: o.iron ?? 100 } as GameState["resources"],
    completedResearch: [],
    prestigeState: { totalPrestiges: 0 } as GameState["prestigeState"],
    megaProjects: [],
    stats: { factoriesBuilt: 4 } as GameState["stats"],
  } as Partial<GameState>;
}

describe("validateLoadBlueprintAction", () => {
  it("builds only the missing buildings at server-scaled cost and bumps factoriesBuilt", () => {
    const res = validateLoadBlueprintAction(
      [{ type: "ironMine", count: 3 }],
      state({ money: 1000, buildings: [building("ironMine", "a")] }),
      config,
    );
    expect(res.valid).toBe(true);
    // existing 1 → costs 100*2^1=200 then 100*2^2=400
    expect(res.correctedState?.money).toBe(400);
    expect(res.correctedState?.buildings).toHaveLength(3);
    expect(res.correctedState?.stats?.factoriesBuilt).toBe(6);
    for (const b of res.correctedState?.buildings?.slice(1) ?? []) {
      expect(b.type).toBe("ironMine");
      expect(b.placedAt).toBe(77);
    }
  });

  it("deducts non-money resources through the build validator", () => {
    const res = validateLoadBlueprintAction([{ type: "smelter", count: 2 }], state({ iron: 25 }), config);
    expect(res.valid).toBe(true);
    expect((res.correctedState?.resources as Record<string, number>).iron).toBe(5);
    expect(res.correctedState?.money).toBe(10_000 - 600);
  });

  it("skips unaffordable/locked builds but applies the rest", () => {
    const res = validateLoadBlueprintAction(
      [
        { type: "lab", count: 1 },
        { type: "ironMine", count: 5 },
      ],
      state({ money: 350 }),
      config,
    );
    expect(res.valid).toBe(true);
    // lab locked; ironMine 100 + 200 = 300, third (400) unaffordable
    expect(res.correctedState?.buildings?.map((b) => b.type)).toEqual(["ironMine", "ironMine"]);
    expect(res.correctedState?.money).toBe(50);
  });

  it("rejects when nothing can be afforded (insufficient money)", () => {
    const res = validateLoadBlueprintAction([{ type: "ironMine", count: 1 }], state({ money: 10 }), config);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Not enough money/);
    expect(res.correctedState).toBeUndefined();
  });

  it("rejects unknown building ids", () => {
    const res = validateLoadBlueprintAction([{ type: "goldPrinter", count: 1 }], state(), config);
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/Unknown building type/);
  });

  it("rejects malformed entries and counts", () => {
    expect(validateLoadBlueprintAction(undefined, state(), config).valid).toBe(false);
    expect(validateLoadBlueprintAction([], state(), config).valid).toBe(false);
    expect(validateLoadBlueprintAction([{ type: "ironMine", count: 0 }], state(), config).valid).toBe(false);
    expect(validateLoadBlueprintAction([{ type: "ironMine", count: 1.5 }], state(), config).valid).toBe(false);
    expect(validateLoadBlueprintAction([{ type: "ironMine", count: 5000 }], state(), config).valid).toBe(false);
    expect(validateLoadBlueprintAction(["x"], state(), config).valid).toBe(false);
  });

  it("enforces entry and per-request build limits", () => {
    const tooMany = Array.from({ length: BLUEPRINT_LOAD_MAX_ENTRIES + 1 }, () => ({ type: "ironMine", count: 1 }));
    expect(validateLoadBlueprintAction(tooMany, state(), config).error).toMatch(/too many entries/);
    const big = validateLoadBlueprintAction(
      [
        { type: "ironMine", count: 1000 },
        { type: "smelter", count: 1000 },
      ],
      state(),
      config,
    );
    expect(big.valid).toBe(false);
    expect(big.error).toContain(`max ${BLUEPRINT_LOAD_MAX_BUILDS}`);
  });

  it("rejects an already-satisfied blueprint", () => {
    const res = validateLoadBlueprintAction(
      [{ type: "ironMine", count: 1 }],
      state({ buildings: [building("ironMine", "a")] }),
      config,
    );
    expect(res.valid).toBe(false);
    expect(res.error).toMatch(/nothing to build/);
  });

  it("is wired as load_blueprint and ignores client money/buildings", () => {
    const res = dispatchAction({
      action: "load_blueprint",
      payload: { buildings: [{ type: "ironMine", count: 1 }], money: 1e12 },
      gameState: state({ money: 150 }),
      config,
      serverState: {} as never,
      userId: "u1",
    }) as { valid: boolean; correctedState?: Partial<GameState> };
    expect(res.valid).toBe(true);
    expect(res.correctedState?.money).toBe(50);
  });
});
