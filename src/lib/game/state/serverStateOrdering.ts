// ============================================
// Server-state ordering guard (time audit T11 / S6)
// ============================================
//
// Server responses (live tick, action correctedState, offline progress,
// cloud load) can arrive out of order. Without a guard, a late response
// computed BEFORE a newer one silently rolls the client store back.
//
// Ordering key, strongest first:
//   1. `state_version` — when both the incoming response and the last
//      applied state carry one, the higher version wins.
//   2. `gameTick` — the client never advances `gameTick` on its own (only
//      `applyServerState` writes it), so the store's current tick IS the
//      last applied server tick. An incoming state with a lower tick is
//      older and is dropped. Equal ticks are accepted (an action that did
//      not advance time still carries newer data).
//
// The guard only runs against a hydrated store. A stub store (fresh page,
// sign-out, account switch) accepts anything, and callers that install a
// new authoritative baseline (bootstrap, version-conflict recovery) pass
// `reset: true`.

export interface ApplyServerStateOptions {
  /** Server `state_version` of the incoming state, when the response has one. */
  stateVersion?: number | null;
  /**
   * Install the incoming state unconditionally and restart ordering from
   * it. Use for a new authoritative baseline: bootstrap, identity change,
   * server version-conflict recovery.
   */
  reset?: boolean;
}

export interface OrderingBaseline {
  hydrated: boolean;
  gameTick: unknown;
  /** Version of the last applied state, or null when unknown. */
  stateVersion: number | null;
}

export type OrderingDecision =
  | { apply: true }
  | { apply: false; reason: "older_state_version" | "older_game_tick" };

// ── Applied-version notifications ─────────────────────────────────────
// The cloud sync layer must send the server's current `state_version` as
// its CAS base. Live-tick / action / offline responses bump it server-side,
// so every versioned apply is broadcast here and CloudSyncService (wired
// in AuthProvider) records it. Kept as a tiny registry so the store does
// not import the per-provider CloudSyncService instance.

export type AppliedStateVersionListener = (
  stateVersion: number,
  info: { reset: boolean },
) => void;

const appliedVersionListeners = new Set<AppliedStateVersionListener>();

export function onServerStateVersionApplied(
  listener: AppliedStateVersionListener,
): () => void {
  appliedVersionListeners.add(listener);
  return () => {
    appliedVersionListeners.delete(listener);
  };
}

export function notifyServerStateVersionApplied(
  stateVersion: number,
  reset: boolean,
): void {
  for (const listener of appliedVersionListeners) {
    try {
      listener(stateVersion, { reset });
    } catch (err) {
      console.warn("[serverStateOrdering] version listener threw:", err);
    }
  }
}

/**
 * Read a server `state_version` from a response body. Accepts the
 * camelCase and snake_case keys; returns null when absent or invalid.
 */
export function readResponseStateVersion(body: unknown): number | null {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  return normalizeStateVersion(b.stateVersion ?? b.state_version);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Normalize a candidate state version (rejects NaN, negatives, non-numbers). */
export function normalizeStateVersion(value: unknown): number | null {
  const n = finiteNumber(value);
  return n !== null && n >= 0 ? n : null;
}

/**
 * Decide whether an incoming server state is at least as new as the
 * state already applied to the store. Pure — no store access.
 */
export function decideServerStateOrder(
  baseline: OrderingBaseline,
  incoming: Record<string, unknown>,
  options: ApplyServerStateOptions = {},
): OrderingDecision {
  if (options.reset || !baseline.hydrated) return { apply: true };

  const incomingVersion = normalizeStateVersion(options.stateVersion);
  if (incomingVersion !== null && baseline.stateVersion !== null) {
    return incomingVersion >= baseline.stateVersion
      ? { apply: true }
      : { apply: false, reason: "older_state_version" };
  }

  const incomingTick = finiteNumber(incoming.gameTick);
  const currentTick = finiteNumber(baseline.gameTick);
  if (incomingTick !== null && currentTick !== null && incomingTick < currentTick) {
    return { apply: false, reason: "older_game_tick" };
  }
  return { apply: true };
}
