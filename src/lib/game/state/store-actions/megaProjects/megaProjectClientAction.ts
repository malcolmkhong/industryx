import type { MegaProject, MegaProjectType } from "../../../shared/types/types";
import { generateId } from "../../../shared/utils/generateId";
import type { SetFn, GetFn } from "../_actionTypes";
import { findMegaProject, getMegaProjectStartError } from "./megaProjectValidation";
import type { createMegaProjectUiEffects } from "./megaProjectUiEffects";

type MegaProjectUiEffects = ReturnType<typeof createMegaProjectUiEffects>;

function validateWithServer(
  action: "start_mega_project" | "contribute_mega_project",
  projectType: MegaProjectType,
) {
  return import("../../../actions/client/actionValidator").then((m) =>
    m.validateActionWithServer(action, { projectType }, generateId()),
  );
}

/**
 * SEC-001: mega-project start, stage progress, resource deduction and
 * completion are decided by the server (`start_mega_project`,
 * `contribute_mega_project`). The client only pre-checks for UX and
 * applies the corrected state; it never activates or advances a project
 * on its own.
 */
export function createMegaProjectClientAction(
  set: SetFn,
  get: GetFn,
  effects: MegaProjectUiEffects,
) {
  return {
    startMegaProject: async (type: MegaProjectType) => {
      const project = findMegaProject(get, type);
      if (!project) return;

      const error = getMegaProjectStartError(get, project);
      if (error) {
        if (project.active || project.completed) effects.warn(error);
        else effects.error(error);
        return;
      }

      const validation = await validateWithServer("start_mega_project", type);
      if (!validation.approved) {
        effects.error(validation.error ?? `${project.name} could not be started`);
        return;
      }
      const serverProjects = validation.correctedState?.megaProjects;
      if (!Array.isArray(serverProjects)) {
        effects.error("Mega project start could not be confirmed by server. Please retry.");
        return;
      }

      set({ megaProjects: serverProjects as MegaProject[] });
      effects.started(project);
    },

    contributeToMegaProject: async (type: MegaProjectType) => {
      const project = findMegaProject(get, type);
      if (!project || !project.active || project.completed) return;

      const stage = project.stages[project.currentStage];
      if (!stage || stage.completed) return;

      const validation = await validateWithServer("contribute_mega_project", type);
      if (!validation.approved) {
        effects.resourcesMissing(stage.name, validation.error);
        return;
      }

      const corrected = validation.correctedState;
      const serverProjects = corrected?.megaProjects;
      const serverProject = Array.isArray(serverProjects)
        ? serverProjects.find((p) => p.type === type)
        : undefined;
      if (!serverProjects || !serverProject || typeof corrected?.money !== "number" || !corrected.resources) {
        effects.error("Mega project progress could not be confirmed by server. Please retry.");
        return;
      }

      set({
        megaProjects: serverProjects as MegaProject[],
        money: corrected.money,
        resources: corrected.resources as ReturnType<GetFn>["resources"],
      });

      if (serverProject.completed) {
        effects.completed(serverProject);
      } else if (serverProject.currentStage > project.currentStage) {
        effects.stageCompleted(serverProject, stage.name);
      } else {
        effects.inProgress(serverProject);
      }
    },
  };
}
