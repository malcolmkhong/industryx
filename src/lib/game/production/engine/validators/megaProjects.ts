// Server-authoritative mega-project validators (start + contribute).
//
// Requirements, stage costs, stage durations and the completion bonus come
// from the server config (`game_config_mega_projects`, loaded into
// `GameConfig.megaProjects`). The persisted project in server state only
// supplies progress bookkeeping (active/currentStage/stageStartedTick).
//
// Stage progression is time-gated without touching the shared tick
// pipeline: a stage may be completed once
// `gameTick - stageStartedTick >= timeRequired`, at which point the
// required resources are deducted atomically with the stage advance.
//
// Materials rule (mirrors the original client rule "maintain the required
// resources to keep construction progressing"): the player must hold the
// WHOLE requirement of the stage being built on start (stage 0) and on
// every contribute - not only at the completion call. Resources are only
// deducted when a stage completes.

import type { GameConfig } from "../../../config/config";
import type {
  MegaProject,
  MegaProjectBonusType,
  ServerGameData,
} from "../../../shared/types/types";
import {
  applyCompleteMegaProjectStageMutation,
  applyMegaProjectProgressMutation,
  applyStartMegaProjectMutation,
} from "../mutators/megaProjects";

interface MegaProjectResult {
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
}

interface ParsedStage {
  requiredResources: Array<{ resource: string; amount: number }>;
  timeRequired: number;
}

const BONUS_TYPES: ReadonlySet<MegaProjectBonusType> = new Set<MegaProjectBonusType>([
  "transportMultiplier",
  "powerMultiplier",
  "researchMultiplier",
  "productionMultiplier",
  "unlimitedStorage",
  "marketMultiplier",
  "extractionMultiplier",
  "workerEfficiency",
  "buildingCostReduction",
]);

type MegaProjectDef = GameConfig["megaProjects"][number];

function isFiniteNonNegative(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function parseStage(raw: unknown): ParsedStage | null {
  if (!raw || typeof raw !== "object") return null;
  const { requiredResources, timeRequired } = raw as {
    requiredResources?: unknown;
    timeRequired?: unknown;
  };
  if (typeof timeRequired !== "number" || !Number.isFinite(timeRequired) || timeRequired <= 0) {
    return null;
  }
  if (!Array.isArray(requiredResources)) return null;
  const reqs: ParsedStage["requiredResources"] = [];
  for (const r of requiredResources) {
    if (!r || typeof r !== "object") return null;
    const { resource, amount } = r as { resource?: unknown; amount?: unknown };
    if (typeof resource !== "string" || !resource || !isFiniteNonNegative(amount)) return null;
    reqs.push({ resource, amount });
  }
  return { requiredResources: reqs, timeRequired };
}

function parseBonus(raw: unknown): MegaProject["bonus"] | null {
  if (!raw || typeof raw !== "object") return null;
  const { type, description, value } = raw as {
    type?: unknown;
    description?: unknown;
    value?: unknown;
  };
  if (typeof type !== "string" || !BONUS_TYPES.has(type as MegaProjectBonusType)) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return {
    type: type as MegaProjectBonusType,
    description: typeof description === "string" ? description : "",
    value,
  };
}

type ResolveResult =
  | { ok: true; def: MegaProjectDef; project: MegaProject }
  | { ok: false; error: string };

function resolveProject(
  projectType: unknown,
  state: Partial<ServerGameData>,
  config: GameConfig,
): ResolveResult {
  if (typeof projectType !== "string" || !projectType) {
    return { ok: false, error: "Missing projectType in payload" };
  }
  if (!Array.isArray(config.megaProjects) || config.megaProjects.length === 0) {
    return { ok: false, error: "Mega project config unavailable" };
  }
  const def = config.megaProjects.find((m) => m.id === projectType);
  if (!def) {
    return { ok: false, error: `Unknown mega project: "${projectType}"` };
  }
  const project = (state.megaProjects ?? []).find((p) => p.type === projectType);
  if (!project) {
    return { ok: false, error: `Mega project "${projectType}" not initialized for this player` };
  }
  if (!Array.isArray(def.stages) || def.stages.length !== project.stages?.length) {
    return { ok: false, error: `Mega project "${projectType}" stage config mismatch` };
  }
  return { ok: true, def, project };
}

function readGameTick(state: Partial<ServerGameData>): number | null {
  const tick = state.gameTick;
  return typeof tick === "number" && Number.isFinite(tick) && tick >= 0 ? tick : null;
}

/**
 * Whole-stage material check: every required resource (money included)
 * must be held in full. Returns an error message or null.
 */
function findMissingStageMaterial(
  stage: ParsedStage,
  state: Partial<ServerGameData>,
  action: string,
): string | null {
  const money = state.money;
  const resources = (state.resources ?? {}) as Record<string, number>;
  for (const req of stage.requiredResources) {
    const have = req.resource === "money" ? money : resources[req.resource];
    const amount = typeof have === "number" && Number.isFinite(have) ? have : 0;
    if (amount < req.amount) {
      return `Not enough ${req.resource} to ${action}. Need ${req.amount}, have ${Math.floor(amount)}`;
    }
  }
  return null;
}

function requirementValue(req: Record<string, unknown>, key: string): number {
  const v = req[key];
  return isFiniteNonNegative(v) ? v : 0;
}

export function validateStartMegaProjectAction(
  projectType: unknown,
  state: Partial<ServerGameData>,
  config: GameConfig,
): MegaProjectResult {
  const resolved = resolveProject(projectType, state, config);
  if (!resolved.ok) return { valid: false, error: resolved.error };
  const { def, project } = resolved;

  if (project.completed) return { valid: false, error: `${def.name} is already completed!` };
  if (project.active) return { valid: false, error: `${def.name} is already active!` };

  const gameTick = readGameTick(state);
  if (gameTick === null) return { valid: false, error: "Server game tick is invalid" };

  const req = (def.unlockRequirement ?? {}) as Record<string, unknown>;
  const needBuildings = requirementValue(req, "buildings");
  const needResearch = requirementValue(req, "research");
  const needPrestige = requirementValue(req, "prestige");
  const haveBuildings = state.buildings?.length ?? 0;
  const haveResearch = state.completedResearch?.length ?? 0;
  const havePrestige = state.prestigeState?.totalPrestiges ?? 0;
  if (haveBuildings < needBuildings) {
    return { valid: false, error: `Need ${needBuildings} buildings! Have ${haveBuildings}` };
  }
  if (haveResearch < needResearch) {
    return { valid: false, error: `Need ${needResearch} research! Have ${haveResearch}` };
  }
  if (havePrestige < needPrestige) {
    return { valid: false, error: `Need ${needPrestige} prestiges! Have ${havePrestige}` };
  }

  // Normally stage 0; a (legacy) inactive project resumes at its current stage.
  const stageIndex = project.currentStage;
  if (
    !Number.isInteger(stageIndex) ||
    stageIndex < 0 ||
    stageIndex >= def.stages.length ||
    project.stages[stageIndex]?.completed
  ) {
    return { valid: false, error: "Mega project stage state is invalid" };
  }
  const stage = parseStage(def.stages[stageIndex]);
  if (!stage) {
    return { valid: false, error: `Mega project "${def.id}" has invalid stage config` };
  }
  const missing = findMissingStageMaterial(stage, state, "start construction");
  if (missing) return { valid: false, error: missing };

  return {
    valid: true,
    correctedState: applyStartMegaProjectMutation({ project, gameTick }, state),
  };
}

export function validateContributeMegaProjectAction(
  projectType: unknown,
  state: Partial<ServerGameData>,
  config: GameConfig,
): MegaProjectResult {
  const resolved = resolveProject(projectType, state, config);
  if (!resolved.ok) return { valid: false, error: resolved.error };
  const { def, project } = resolved;

  if (project.completed) return { valid: false, error: `${def.name} is already completed!` };
  if (!project.active) return { valid: false, error: `${def.name} is not active` };

  const gameTick = readGameTick(state);
  if (gameTick === null) return { valid: false, error: "Server game tick is invalid" };

  const stageIndex = project.currentStage;
  if (!Number.isInteger(stageIndex) || stageIndex < 0 || stageIndex >= def.stages.length) {
    return { valid: false, error: "Mega project stage index is invalid" };
  }
  if (project.stages[stageIndex]?.completed) {
    return { valid: false, error: "Mega project stage already completed" };
  }
  const stage = parseStage(def.stages[stageIndex]);
  if (!stage) {
    return { valid: false, error: `Mega project "${def.id}" has invalid stage config` };
  }

  // Construction only progresses while the whole stage requirement is held.
  const missing = findMissingStageMaterial(stage, state, "continue construction");
  if (missing) return { valid: false, error: missing };

  // Projects activated before server tracking existed have no start tick:
  // start the stage timer now (no economy change).
  const startedAt = project.stageStartedTick;
  if (typeof startedAt !== "number" || !Number.isFinite(startedAt) || startedAt > gameTick) {
    return {
      valid: true,
      correctedState: applyMegaProjectProgressMutation(
        { project, progress: 0, stageStartedTick: gameTick },
        state,
      ),
    };
  }

  const progress = Math.min(1, (gameTick - startedAt) / stage.timeRequired);
  if (progress < 1) {
    return {
      valid: true,
      correctedState: applyMegaProjectProgressMutation(
        { project, progress, stageStartedTick: startedAt },
        state,
      ),
    };
  }

  // Materials were verified above (whole stage requirement held).
  const isFinalStage = stageIndex + 1 >= def.stages.length;
  const bonus = isFinalStage ? parseBonus(def.bonus) : project.bonus;
  if (!bonus) {
    return { valid: false, error: `Mega project "${def.id}" has invalid bonus config` };
  }

  return {
    valid: true,
    correctedState: applyCompleteMegaProjectStageMutation(
      { project, requiredResources: stage.requiredResources, gameTick, bonus },
      state,
    ),
  };
}
