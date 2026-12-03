// ============================================
// IndustriaX: Cloud-sync snapshot policy (server side)
// ============================================
//
// Pure helpers used by POST /api/game/state/sync (audit T3 / T11):
//
//   1. `classifyClientBaseVersion` — the client must say which server
//      `state_version` its snapshot was built on. Anything other than the
//      current server version is a stale (or forged) snapshot: the route
//      answers 409 with the authoritative state and persists nothing. A
//      stale snapshot is explained by version history, so it is NEVER a
//      cheat signal.
//
//   2. `mergeClientOwnedSyncFields` — the server row is authoritative. Only
//      an explicit allow-list of client-owned, non-economy fields is copied
//      from the client snapshot onto the server full_state. Every economy,
//      timer, reward, tick and speed field keeps the server value
//      (RULES.md SEC-001). Invalid client values for allow-listed fields are
//      dropped (server value kept), never coerced.
//
// No I/O here — keep it pure so it is unit-testable without DB mocks.
// ============================================

import { VALID_RESOURCE_KEYS } from "@/lib/game/config/balance/balanceConfig";

type UnknownRecord = Record<string, unknown>;

// ─── Base version ───────────────────────────────────────────────────────

export type ClientBaseVersionVerdict =
  | { kind: "current" }
  | { kind: "stale"; clientVersion: number; serverVersion: number }
  | { kind: "ahead"; clientVersion: number; serverVersion: number };

/**
 * Parse the client-declared base version from the request body.
 * Returns null when it is missing or not a non-negative safe integer.
 */
export function parseClientBaseVersion(value: unknown): number | null {
  if (typeof value !== "number") return null;
  if (!Number.isSafeInteger(value) || value < 0) return null;
  return value;
}

/**
 * Compare the client snapshot's base version with the server row version.
 *
 * - equal  → "current": snapshot was built on the latest server state.
 * - lower  → "stale": another writer (live tick, action, offline settle,
 *            another tab) committed since the client hydrated.
 * - higher → "ahead": cannot come from server history (versions only grow);
 *            treated as a conflict too. Nothing is persisted either way.
 */
export function classifyClientBaseVersion(
  clientVersion: number,
  serverVersion: number,
): ClientBaseVersionVerdict {
  if (clientVersion === serverVersion) return { kind: "current" };
  if (clientVersion < serverVersion) {
    return { kind: "stale", clientVersion, serverVersion };
  }
  return { kind: "ahead", clientVersion, serverVersion };
}

// ─── Client-owned field allow-list ──────────────────────────────────────

/**
 * Fields a client may write through cloud sync. Everything else in the
 * snapshot is ignored and the server row value is kept.
 *
 * - trackedQuest       UI pin of a quest id (must reference a server quest).
 * - autoSellResources  player preference; the sells themselves go through
 *                      server-validated trade actions.
 * - blueprints         saved layout templates (counts only; building them
 *                      still costs money through server actions).
 */
export const CLIENT_OWNED_SYNC_FIELDS = [
  "trackedQuest",
  "autoSellResources",
  "blueprints",
] as const;

export type ClientOwnedSyncField = (typeof CLIENT_OWNED_SYNC_FIELDS)[number];

const MAX_TRACKED_QUEST_ID_LENGTH = 128;
/** Raw entry cap before de-duplication (dedup result is bounded by the key set). */
const MAX_AUTO_SELL_ENTRIES = 256;
const MAX_BLUEPRINTS = 50;
const MAX_BLUEPRINT_ENTRIES = 100;
const MAX_BLUEPRINT_ENTRY_COUNT = 10_000;
const MAX_BLUEPRINT_NAME_LENGTH = 100;
const MAX_BLUEPRINT_ID_LENGTH = 128;
const MAX_BLUEPRINT_LIKES = 1_000_000_000;
const MAX_BLUEPRINTS_JSON_BYTES = 64 * 1024;

function isRecord(value: unknown): value is UnknownRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBoundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function sanitizeTrackedQuest(
  value: unknown,
  serverState: UnknownRecord,
): { ok: true; value: string | null } | { ok: false } {
  if (value === null) return { ok: true, value: null };
  if (!isBoundedString(value, MAX_TRACKED_QUEST_ID_LENGTH)) return { ok: false };
  const quests = Array.isArray(serverState.quests) ? serverState.quests : [];
  const known = quests.some((q) => isRecord(q) && q.id === value);
  return known ? { ok: true, value } : { ok: false };
}

function sanitizeAutoSellResources(
  value: unknown,
): { ok: true; value: string[] } | { ok: false } {
  if (!Array.isArray(value)) return { ok: false };
  if (value.length > MAX_AUTO_SELL_ENTRIES) return { ok: false };
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !VALID_RESOURCE_KEYS.has(item)) {
      return { ok: false };
    }
    if (!out.includes(item)) out.push(item);
  }
  return { ok: true, value: out };
}

function sanitizeBlueprintEntries(
  value: unknown,
): { type: string; count: number }[] | null {
  if (!Array.isArray(value) || value.length > MAX_BLUEPRINT_ENTRIES) return null;
  const out: { type: string; count: number }[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    if (!isBoundedString(entry.type, MAX_BLUEPRINT_ID_LENGTH)) return null;
    const count = entry.count;
    if (
      typeof count !== "number" ||
      !Number.isInteger(count) ||
      count < 0 ||
      count > MAX_BLUEPRINT_ENTRY_COUNT
    ) {
      return null;
    }
    out.push({ type: entry.type, count });
  }
  return out;
}

function sanitizeBlueprints(
  value: unknown,
): { ok: true; value: UnknownRecord[] } | { ok: false } {
  if (!Array.isArray(value) || value.length > MAX_BLUEPRINTS) {
    return { ok: false };
  }
  const out: UnknownRecord[] = [];
  for (const bp of value) {
    if (!isRecord(bp)) return { ok: false };
    if (!isBoundedString(bp.id, MAX_BLUEPRINT_ID_LENGTH)) return { ok: false };
    if (!isBoundedString(bp.name, MAX_BLUEPRINT_NAME_LENGTH)) {
      return { ok: false };
    }
    const buildings = sanitizeBlueprintEntries(bp.buildings);
    const transportLines = sanitizeBlueprintEntries(bp.transportLines);
    if (!buildings || !transportLines) return { ok: false };
    if (typeof bp.savedAt !== "number" || !Number.isFinite(bp.savedAt)) {
      return { ok: false };
    }
    if (typeof bp.shared !== "boolean") return { ok: false };
    const likes = bp.likes;
    if (
      typeof likes !== "number" ||
      !Number.isInteger(likes) ||
      likes < 0 ||
      likes > MAX_BLUEPRINT_LIKES
    ) {
      return { ok: false };
    }
    // Rebuild the object so unknown keys cannot ride along.
    out.push({
      id: bp.id,
      name: bp.name,
      buildings,
      transportLines,
      savedAt: bp.savedAt,
      shared: bp.shared,
      likes,
    });
  }
  if (JSON.stringify(out).length > MAX_BLUEPRINTS_JSON_BYTES) {
    return { ok: false };
  }
  return { ok: true, value: out };
}

export interface ClientOwnedMergeResult {
  /** New full_state: server state with accepted client-owned fields applied. */
  state: UnknownRecord;
  /** Allow-listed fields whose client value was applied. */
  applied: ClientOwnedSyncField[];
  /** Allow-listed fields present in the snapshot but invalid (server value kept). */
  rejected: ClientOwnedSyncField[];
}

/**
 * Build the state to persist: start from the authoritative server
 * full_state and copy ONLY valid allow-listed client-owned fields.
 * Does not mutate either input.
 */
export function mergeClientOwnedSyncFields(
  serverState: UnknownRecord,
  clientState: UnknownRecord,
): ClientOwnedMergeResult {
  const state: UnknownRecord = { ...serverState };
  const applied: ClientOwnedSyncField[] = [];
  const rejected: ClientOwnedSyncField[] = [];

  for (const field of CLIENT_OWNED_SYNC_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(clientState, field)) continue;
    const raw = clientState[field];
    let result: { ok: true; value: unknown } | { ok: false };
    switch (field) {
      case "trackedQuest":
        result = sanitizeTrackedQuest(raw, serverState);
        break;
      case "autoSellResources":
        result = sanitizeAutoSellResources(raw);
        break;
      case "blueprints":
        result = sanitizeBlueprints(raw);
        break;
    }
    if (result.ok) {
      state[field] = result.value;
      applied.push(field);
    } else {
      rejected.push(field);
    }
  }

  return { state, applied, rejected };
}
