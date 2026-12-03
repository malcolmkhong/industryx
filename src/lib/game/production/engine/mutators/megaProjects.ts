// Server-authoritative mega-project mutations (start + stage completion).
//
// Assumes `validators/megaProjects.ts` verified unlock requirements,
// stage timing and resource availability against the server config.

import type {
  MegaProject,
  ResourceType,
  ServerGameData,
} from "../../../shared/types/types";

function replaceProject(
  state: Partial<ServerGameData>,
  next: MegaProject,
): MegaProject[] {
  return (state.megaProjects ?? []).map((p) => (p.type === next.type ? next : p));
}

export function applyStartMegaProjectMutation(
  input: { project: MegaProject; gameTick: number },
  state: Partial<ServerGameData>,
): Partial<ServerGameData> {
  return {
    megaProjects: replaceProject(state, {
      ...input.project,
      active: true,
      progress: 0,
      stageStartedTick: input.gameTick,
    }),
  };
}

/** Persist construction progress only (no economy change). */
export function applyMegaProjectProgressMutation(
  input: { project: MegaProject; progress: number; stageStartedTick: number },
  state: Partial<ServerGameData>,
): Partial<ServerGameData> {
  return {
    megaProjects: replaceProject(state, {
      ...input.project,
      progress: input.progress,
      stageStartedTick: input.stageStartedTick,
    }),
  };
}

export interface CompleteMegaProjectStageInput {
  project: MegaProject;
  requiredResources: Array<{ resource: string; amount: number }>;
  gameTick: number;
  /** Server-config bonus applied when the final stage completes. */
  bonus: MegaProject["bonus"];
}

export function applyCompleteMegaProjectStageMutation(
  input: CompleteMegaProjectStageInput,
  state: Partial<ServerGameData>,
): Partial<ServerGameData> {
  const { project, requiredResources, gameTick, bonus } = input;

  let money = state.money ?? 0;
  const resources: Record<string, number> = { ...(state.resources ?? {}) };
  for (const req of requiredResources) {
    if (req.resource === "money") {
      money -= req.amount;
    } else {
      resources[req.resource] = (resources[req.resource] ?? 0) - req.amount;
    }
  }

  const stages = project.stages.map((s, i) =>
    i === project.currentStage ? { ...s, completed: true } : s,
  );
  const nextStage = project.currentStage + 1;
  const finished = nextStage >= project.stages.length;

  const nextProject: MegaProject = finished
    ? {
        ...project,
        stages,
        currentStage: project.stages.length - 1,
        progress: 1,
        active: false,
        completed: true,
        bonus,
        stageStartedTick: gameTick,
      }
    : {
        ...project,
        stages,
        currentStage: nextStage,
        progress: 0,
        stageStartedTick: gameTick,
      };

  return {
    money,
    resources: resources as Record<ResourceType, number>,
    megaProjects: replaceProject(state, nextProject),
  };
}
