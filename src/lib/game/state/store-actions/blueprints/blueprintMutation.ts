// ============================================
// blueprintMutation.ts
//
// Client-side blueprint mutation actions. Orchestrates:
//   • blueprintSerialization  — encode/decode share codes
//   • blueprintValidation     — bounds + type checks
//   • blueprintUiEffects      — notifications
//
// State shape updates only happen here. Each UI side-effect is
// delegated to the injected `effects` interface so the mutation logic
// stays testable in isolation.
// ============================================

import type {
  Blueprint,
  BuildingInstance,
  BuildingType,
  TransportType,
} from "../../../shared/types/types";
// `loadBlueprint` is server-authoritative (`load_blueprint` action).
import { generateId } from "../../../shared/utils/generateId";
import type { SetFn, GetFn } from "../_actionTypes";
import {
  deserializeBlueprint,
  serializeBlueprint,
} from "./blueprintSerialization";
import { validateBlueprint } from "./blueprintValidation";
import type { BlueprintUiEffects } from "./blueprintUiEffects";

export function createBlueprintMutationActions(
  set: SetFn,
  get: GetFn,
  effects: BlueprintUiEffects,
) {
  return {
    saveBlueprint: (name: string) => {
      const state = get();

      const buildingCounts: Record<string, number> = {};
      state.buildings.forEach((b) => {
        buildingCounts[b.type] = (buildingCounts[b.type] || 0) + 1;
      });
      const buildings = Object.entries(buildingCounts).map(([type, count]) => ({
        type: type as BuildingType,
        count,
      }));

      const transportCounts: Record<string, number> = {};
      state.transportLines.forEach((t) => {
        transportCounts[t.type] = (transportCounts[t.type] || 0) + 1;
      });
      const transportLines = Object.entries(transportCounts).map(
        ([type, count]) => ({
          type: type as TransportType,
          count,
        }),
      );

      const blueprint: Blueprint = {
        id: generateId(),
        name,
        buildings,
        transportLines,
        savedAt: Date.now(),
        shared: false,
        likes: 0,
      };

      set({ blueprints: [blueprint, ...state.blueprints] });
      effects.notifySaved(name);
    },

    // SEC-001: the server prices, unlock-checks and places every building
    // (`load_blueprint` reuses the build validator). The client only sends
    // the `{ type, count }` targets and applies the corrected state.
    loadBlueprint: async (id: string) => {
      const state = get();
      const blueprint = state.blueprints.find((bp) => bp.id === id);
      if (!blueprint) {
        effects.notifyBlueprintNotFound();
        return;
      }

      const requested = blueprint.buildings.reduce((sum, bp) => {
        const current = state.buildings.filter((b) => b.type === bp.type).length;
        return sum + Math.max(0, bp.count - current);
      }, 0);
      if (requested === 0) {
        effects.notifyLoaded(blueprint.name, 0, 0);
        return;
      }

      const validation = await import("../../../actions/client/actionValidator").then((m) =>
        m.validateActionWithServer(
          "load_blueprint",
          {
            buildings: blueprint.buildings.map((b) => ({ type: b.type, count: b.count })),
          },
          generateId(),
        ),
      );
      if (!validation.approved) {
        effects.notifyLoadRejected(blueprint.name, validation.error);
        return;
      }

      const corrected = validation.correctedState;
      const serverBuildings = corrected?.buildings;
      if (
        !Array.isArray(serverBuildings) ||
        typeof corrected?.money !== "number" ||
        !corrected.resources ||
        !corrected.stats
      ) {
        effects.notifyLoadRejected(blueprint.name, "server did not confirm the result");
        return;
      }

      const built = Math.max(0, serverBuildings.length - get().buildings.length);
      set({
        money: corrected.money,
        buildings: serverBuildings as BuildingInstance[],
        resources: corrected.resources as typeof state.resources,
        stats: corrected.stats as typeof state.stats,
      });
      effects.notifyLoaded(blueprint.name, built, Math.max(0, requested - built));
    },

    deleteBlueprint: (id: string) => {
      const state = get();
      set({ blueprints: state.blueprints.filter((bp) => bp.id !== id) });
      effects.notifyDeleted();
    },

    renameBlueprint: (id: string, name: string) => {
      const state = get();
      set({
        blueprints: state.blueprints.map((bp) =>
          bp.id === id ? { ...bp, name } : bp,
        ),
      });
    },

    exportBlueprint: (id: string) => {
      const state = get();
      const blueprint = state.blueprints.find((bp) => bp.id === id);
      if (!blueprint) return "";
      return serializeBlueprint(blueprint);
    },

    // M8 FIX: Blueprint import — orchestrates deserialize → validate,
    // dispatching the correct notification per failure reason.
    importBlueprint: (code: string) => {
      const decoded = deserializeBlueprint(code);
      if (!decoded) {
        effects.notifyInvalidCode();
        return false;
      }

      const result = validateBlueprint(decoded);
      if (!result.ok) {
        switch (result.reason) {
          case "oversizeBuildings":
            effects.notifyOversizeBuildings(result.count, result.limit);
            break;
          case "oversizeTransport":
            effects.notifyOversizeTransport(result.count, result.limit);
            break;
          case "empty":
            effects.notifyEmptyBlueprint();
            break;
          case "structure":
            effects.notifyInvalidCode();
            break;
        }
        return false;
      }

      const v = result.blueprint;
      v.warnings.forEach((warning) => {
        effects.notifyValidationWarning(warning);
      });

      const blueprint: Blueprint = {
        id: generateId(),
        name: v.name,
        buildings: v.validBuildings,
        transportLines: v.validTransport,
        savedAt: Date.now(),
        shared: v.shared,
        likes: 0,
      };

      const state = get();
      set({ blueprints: [blueprint, ...state.blueprints] });
      effects.notifyImported(
        blueprint.name,
        v.validBuildings.length,
        v.validTransport.length,
      );
      return true;
    },
  };
}
