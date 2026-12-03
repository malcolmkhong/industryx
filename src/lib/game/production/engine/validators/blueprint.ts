// Server-authoritative blueprint load ("apply layout") validator.
//
// A blueprint is only a build plan: `{ type, count }` targets. The server
// reuses `validateBuildAction` (unlock checks + scaled cost + mega-project
// discount + affordability) for every missing building, applying each
// build to a working copy of the server state. Builds that fail (locked,
// unaffordable) are skipped, mirroring the previous client behaviour, but
// money/buildings/resources/stats are always computed here.

import type { GameConfig } from "../../../config/config";
import type { ServerGameData } from "../../../shared/types/types";
import { validateBuildAction } from "./build";

/** Max `{type,count}` entries accepted per load (matches import bounds). */
export const BLUEPRINT_LOAD_MAX_ENTRIES = 500;
/** Max target count per building type (matches import bounds). */
export const BLUEPRINT_LOAD_MAX_COUNT_PER_TYPE = 1000;
/** Max buildings placed by a single load request (bounds server work). */
export const BLUEPRINT_LOAD_MAX_BUILDS = 500;

export interface BlueprintLoadEntry {
  type: string;
  count: number;
}

interface LoadBlueprintResult {
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
}

type ParseResult =
  | { ok: true; entries: BlueprintLoadEntry[] }
  | { ok: false; error: string };

export function parseBlueprintLoadEntries(
  raw: unknown,
  config: GameConfig,
): ParseResult {
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, error: "Missing blueprint buildings in payload" };
  }
  if (raw.length > BLUEPRINT_LOAD_MAX_ENTRIES) {
    return {
      ok: false,
      error: `Blueprint has too many entries (max ${BLUEPRINT_LOAD_MAX_ENTRIES})`,
    };
  }

  const merged = new Map<string, number>();
  for (const item of raw) {
    if (!item || typeof item !== "object") {
      return { ok: false, error: "Invalid blueprint entry" };
    }
    const { type, count } = item as { type?: unknown; count?: unknown };
    if (typeof type !== "string" || !type) {
      return { ok: false, error: "Invalid blueprint entry type" };
    }
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 1 ||
      count > BLUEPRINT_LOAD_MAX_COUNT_PER_TYPE
    ) {
      return {
        ok: false,
        error: `Invalid count for "${type}" (1-${BLUEPRINT_LOAD_MAX_COUNT_PER_TYPE})`,
      };
    }
    if (!Object.prototype.hasOwnProperty.call(config.buildings, type)) {
      return { ok: false, error: `Unknown building type "${type}" in blueprint` };
    }
    // Duplicate type entries: the larger target wins (no double counting).
    merged.set(type, Math.max(merged.get(type) ?? 0, count));
  }

  return {
    ok: true,
    entries: [...merged.entries()].map(([type, count]) => ({ type, count })),
  };
}

export function validateLoadBlueprintAction(
  rawEntries: unknown,
  state: Partial<ServerGameData>,
  config: GameConfig,
): LoadBlueprintResult {
  const parsed = parseBlueprintLoadEntries(rawEntries, config);
  if (!parsed.ok) return { valid: false, error: parsed.error };

  const money = state.money;
  if (typeof money !== "number" || !Number.isFinite(money)) {
    return { valid: false, error: "Server money is invalid" };
  }

  const buildings = state.buildings ?? [];
  let totalNeeded = 0;
  for (const entry of parsed.entries) {
    const current = buildings.filter((b) => b.type === entry.type).length;
    totalNeeded += Math.max(0, entry.count - current);
  }
  if (totalNeeded === 0) {
    return { valid: false, error: "Blueprint already satisfied — nothing to build" };
  }
  if (totalNeeded > BLUEPRINT_LOAD_MAX_BUILDS) {
    return {
      valid: false,
      error: `Blueprint needs ${totalNeeded} buildings; max ${BLUEPRINT_LOAD_MAX_BUILDS} per load`,
    };
  }

  let working: Partial<ServerGameData> = state;
  let built = 0;
  let firstError: string | undefined;

  for (const entry of parsed.entries) {
    const current = (working.buildings ?? []).filter((b) => b.type === entry.type).length;
    const needed = entry.count - current;
    for (let i = 0; i < needed; i++) {
      const result = validateBuildAction(entry.type, working, config);
      if (!result.valid || !result.correctedState) {
        firstError ??= result.error;
        // Same type will fail again (cost only grows); move to next type.
        break;
      }
      working = { ...working, ...result.correctedState };
      built++;
    }
  }

  if (built === 0) {
    return {
      valid: false,
      error: firstError ?? "No blueprint buildings could be built",
    };
  }

  return {
    valid: true,
    correctedState: {
      money: working.money,
      buildings: working.buildings,
      resources: working.resources,
      ...(working.stats ? { stats: working.stats } : {}),
    },
  };
}
