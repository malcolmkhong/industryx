import type { MegaProject } from "../../../shared/types/types";
import type { GetFn } from "../_actionTypes";

export function createMegaProjectUiEffects(get: GetFn) {
  return {
    warn(message: string): void {
      get().addNotification("warning", message);
    },

    error(message: string): void {
      get().addNotification("error", message);
    },

    started(project: MegaProject): void {
      get().addNotification(
        "info",
        `Mega Project started: ${project.name}! Complete each stage once construction time has elapsed and the required resources are available.`,
      );
    },

    resourcesMissing(stageName: string, serverError?: string): void {
      get().addNotification(
        "error",
        serverError
          ? `${stageName}: ${serverError}`
          : `Not enough resources for ${stageName}!`,
      );
    },

    inProgress(project: MegaProject): void {
      const stage = project.stages[project.currentStage];
      if (!stage) return;
      get().addNotification(
        "info",
        `${project.name}: ${stage.name} under construction (${Math.floor(project.progress * 100)}%).`,
      );
    },

    stageCompleted(project: MegaProject, completedStageName: string): void {
      get().addNotification(
        "info",
        `⚡ ${project.name}: ${completedStageName} complete! Stage ${project.currentStage + 1}/${project.stages.length} started.`,
      );
    },

    completed(project: MegaProject): void {
      get().addNotification(
        "success",
        `🏆 MEGA PROJECT COMPLETE: ${project.name}! ${project.bonus.description}`,
      );
    },
  };
}
