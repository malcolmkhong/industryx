import type { MegaProject, MegaProjectType } from "../../../shared/types/types";
import type { GetFn } from "../_actionTypes";

export function findMegaProject(get: GetFn, type: MegaProjectType): MegaProject | undefined {
  return get().megaProjects.find((project) => project.type === type);
}

export function getMegaProjectStartError(get: GetFn, project: MegaProject): string | null {
  const state = get();

  if (project.active) return `${project.name} is already active!`;
  if (project.completed) return `${project.name} is already completed!`;

  const req = project.unlockRequirement;
  if (req.buildings && state.buildings.length < req.buildings) {
    return `Need ${req.buildings} buildings! Have ${state.buildings.length}`;
  }
  if (req.research && state.completedResearch.length < req.research) {
    return `Need ${req.research} research! Have ${state.completedResearch.length}`;
  }
  if (req.prestige && state.prestigeState.totalPrestiges < req.prestige) {
    return `Need ${req.prestige} prestiges! Have ${state.prestigeState.totalPrestiges}`;
  }

  // UX pre-check mirroring the server rule (validators/megaProjects.ts):
  // the whole requirement of the stage being started must be held. The
  // server remains the authority; this only avoids a doomed round trip.
  const stage = project.stages[project.currentStage];
  if (stage && Array.isArray(stage.requiredResources)) {
    const resources = (state.resources ?? {}) as Record<string, number>;
    for (const required of stage.requiredResources) {
      const key = required.resource as string;
      const raw = key === "money" ? state.money : resources[key];
      const have = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
      if (have < required.amount) {
        return `Not enough ${key} to start construction. Need ${required.amount}, have ${Math.floor(have)}`;
      }
    }
  }

  return null;
}
