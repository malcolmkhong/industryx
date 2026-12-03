/**
 * CloudSyncService — Phase 5.
 *
 * Owns cloud sync state and operations independently of React. The orchestrator
 * drives load/save timing. The useCloudSync hook facade reads from this service
 * and exposes the legacy CloudSyncState shape to consumers.
 *
 * Per Q5: the isNew branch and migrate-guest auto-call are removed. Cloud
 * load always treats the server as authoritative. migrate-guest remains
 * callable as a legacy fallback (not invoked from normal startup).
 *
 * State lives outside React so the orchestrator (a plain class) can mutate it
 * directly via subscriptions.
 */

import type {
  CloudBlockState,
  CloudSyncServiceState,
  ServerAuthority,
  SyncResult,
  LoadResult,
} from "./types";
import { applyServerState, useGameStore } from "@/lib/game/state/store";
import { CLIENT_OWNED_SYNC_FIELDS } from "@/lib/auth/syncSnapshotPolicy";

/**
 * Server state with the client-owned sync fields (trackedQuest,
 * autoSellResources, blueprints) replaced by the local store's values.
 * Used after a 409: everything else stays server-authoritative.
 */
export function withLocalClientOwnedFields(
  serverFullState: Record<string, unknown>,
  localState: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...serverFullState };
  for (const field of CLIENT_OWNED_SYNC_FIELDS) {
    if (field in localState && localState[field] !== undefined) {
      merged[field] = localState[field];
    }
  }
  return merged;
}

// Phase 5.5: 60s (was 120s) — halve the data-loss window on browser close.
// Still bandwith-cheap (1 save per player per minute), still per-player
// deduplicated by `lastSavedGameTick` check.
const AUTO_SAVE_INTERVAL = 60_000;
// H2 audit fix: wall-clock fallback. If the game tick hasn't advanced
// (idle player), the tick-driven auto-save would never fire. Force a save
// every 5min so the server's state_version / last_saved_at doesn't go stale.
const WALL_CLOCK_FORCE_SAVE_MS = 5 * 60_000;

type Listener = () => void;
type BlockListener = (blocked: CloudBlockState | null) => void;

export class CloudSyncService {
  private userId: string | null = null;
  private isServerAuthoritative = false;
  // Hydration guard (BUG-094): set to true once the orchestrator has
  // applied server-loaded state at least once during the current session.
  // The save() entry point blocks writes while false so a stub/initial
  // store (gameTick=0, money=initial) cannot ship to the server before
  // the cloud load completes — which would otherwise trigger the
  // "Game tick went backwards" critical violation and (until 9ac2557d)
  // bypass admin override and wipe the server-authoritative state.
  private isHydrated = false;
  private serverStateHash: string | null = null;
  private serverStateVersion: number | null = null;
  private blockedState: CloudBlockState | null = null;
  private isSyncing = false;
  private lastSyncAt: number | null = null;
  private lastAutoSaveAt: number | null = null;
  private lastSavedGameTick: number | null = null;
  // Wall-clock start of the current auto-save window (T2 / audit S1).
  // Set on hydration and after every save so a fresh session does not
  // read "never saved" as "0 ms since last save" and stall auto-save.
  // Kept separate from the public `lastAutoSaveAt`, which only records
  // real saves for the account settings display.
  private autoSaveWindowStartAt: number | null = null;
  private autoSaveTimer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<Listener>();
  private blockListeners = new Set<BlockListener>();

  setUserId(userId: string | null): void {
    this.userId = userId;
    if (userId === null) {
      // Signing out / identity change — drop the hydration flag so the
      // next sign-in must load before saving. Resetting here too because
      // clearPreviousUserState also resets the Zustand store to stub.
      this.isHydrated = false;
      // The previous user's save markers must not suppress or delay the
      // next user's first save.
      this.lastSavedGameTick = null;
      this.autoSaveWindowStartAt = null;
    }
  }

  /**
   * Mark the cloud layer as hydrated (server-authoritative state has
   * been applied to the local store at least once). Called by the
   * orchestrator inside `applyServerState(...)` AFTER the store has
   * been updated with the loaded fullState. Until this is set, save()
   * refuses to write — preventing stub-state wipes during hot reloads,
   * bootstrap races, or slow-network first paints.
   *
   * T2 (time audit S2): applying server state is a sync point, exactly
   * like a successful `load()`, so it also stamps `lastSyncAt` and opens
   * the auto-save window. Pass the applied server `gameTick` when known:
   * it is what the server already holds, so an unchanged store is not
   * re-uploaded by the next auto-save or unload flush.
   */
  markHydrated(serverGameTick?: number): void {
    const now = Date.now();
    this.isHydrated = true;
    this.lastSyncAt = now;
    this.autoSaveWindowStartAt = now;
    if (typeof serverGameTick === "number" && Number.isFinite(serverGameTick)) {
      this.lastSavedGameTick = serverGameTick;
    }
    this.notify();
  }

  /**
   * Record the server `state_version` the client now mirrors, so the next
   * save uses it as its CAS base. Live-tick / action / offline responses
   * bump the version server-side; without this every autosave after one
   * of them would 409. Monotonic unless `force` (a new authoritative
   * baseline such as bootstrap or an identity change).
   */
  setKnownStateVersion(
    stateVersion: number | null | undefined,
    options: { force?: boolean } = {},
  ): void {
    if (
      typeof stateVersion !== "number" ||
      !Number.isFinite(stateVersion) ||
      stateVersion < 0
    ) {
      return;
    }
    const current = this.serverStateVersion;
    if (!options.force && current !== null && stateVersion <= current) return;
    if (current === stateVersion) return;
    this.serverStateVersion = stateVersion;
    // The hash belongs to the old version; the sync route keys on version.
    this.serverStateHash = null;
    this.isServerAuthoritative = true;
    this.notify();
  }

  /** Forget the previous identity's server version/hash (identity change). */
  resetServerAuthority(): void {
    this.serverStateHash = null;
    this.serverStateVersion = null;
    this.isServerAuthoritative = false;
    this.notify();
  }

  isHydratedState(): boolean {
    return this.isHydrated;
  }

  getUserId(): string | null {
    return this.userId;
  }

  getServerAuthority(): ServerAuthority {
    return {
      serverStateHash: this.serverStateHash,
      serverStateVersion: this.serverStateVersion,
      isServerAuthoritative: this.isServerAuthoritative,
    };
  }

  getBlockedState(): CloudBlockState | null {
    return this.blockedState;
  }

  private cachedSnapshot: CloudSyncServiceState | null = null;

  getState(): CloudSyncServiceState {
    // Cache the snapshot reference. useSyncExternalStore relies on Object.is
    // equality; a fresh object literal each call would trigger infinite renders.
    if (this.cachedSnapshot === null) {
      this.cachedSnapshot = {
        blockedState: this.blockedState,
        isSyncing: this.isSyncing,
        lastSyncAt: this.lastSyncAt,
        lastAutoSaveAt: this.lastAutoSaveAt,
        serverStateHash: this.serverStateHash,
        serverStateVersion: this.serverStateVersion,
        isServerAuthoritative: this.isServerAuthoritative,
      };
    }
    return this.cachedSnapshot;
  }

  private invalidateSnapshot(): void {
    this.cachedSnapshot = null;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onBlockedChange(listener: BlockListener): () => void {
    this.blockListeners.add(listener);
    return () => {
      this.blockListeners.delete(listener);
    };
  }

  private notify(): void {
    this.invalidateSnapshot();
    for (const l of this.listeners) {
      try {
        l();
      } catch (err) {
        console.warn("[CloudSyncService] listener threw:", err);
      }
    }
  }

  private setBlocked(blocked: CloudBlockState | null): void {
    this.blockedState = blocked;
    for (const l of this.blockListeners) {
      try {
        l(blocked);
      } catch (err) {
        console.warn("[CloudSyncService] block listener threw:", err);
      }
    }
    this.notify();
  }

  clearBlocked(): void {
    this.setBlocked(null);
  }

  private setServerAuthority(auth: ServerAuthority): void {
    this.serverStateHash = auth.serverStateHash;
    this.serverStateVersion = auth.serverStateVersion;
    this.isServerAuthoritative = auth.isServerAuthoritative;
    this.notify();
  }

  /**
   * Load cloud state. Called by orchestrator on READY state (anon or auth).
   * Per Q5: server_game_state already exists for anon (initialize-guest
   * creates it). For auth: server is authoritative, applies cloud state.
   * Returns load result for orchestrator to apply to game store.
   */
  async load(): Promise<LoadResult> {
    if (!this.userId) return { success: false, error: "Not authenticated" };
    try {
      const res = await fetch(`/api/game/state/sync?userId=${this.userId}`);
      if (res.status >= 400) {
        const body = (await res.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
        const mapping = mapLoadErrorToBlock(res.status, body);
        if (mapping) {
          this.setBlocked(mapping.blocked);
          return { success: false, error: mapping.userMessage };
        }
        return { success: false, error: `Server error: ${res.status}` };
      }
      const data = await res.json();
      if (data.isNew) {
        this.setBlocked({
          isBlocked: true,
          reason: "Server did not return initialized game state.",
          code: "SERVER_UNAVAILABLE",
          detectedAt: Date.now(),
        });
        return {
          success: false,
          error: "Server did not return initialized game state",
        };
      }
      if (data.data?.fullState) {
        const cloudState = data.data.fullState as Record<string, unknown>;
        this.setServerAuthority({
          serverStateHash:
            (data.data.stateHash as string | undefined) ?? this.serverStateHash,
          serverStateVersion:
            (data.data.stateVersion as number | undefined) ??
            this.serverStateVersion,
          isServerAuthoritative: true,
        });
        // Mark the cloud load as a sync point. Consumers such as
        // useOfflineProgressCheck wait for this before asking the server
        // to settle elapsed ticks.
        this.lastSyncAt = Date.now();
        this.notify();
        return { success: true, data: cloudState, conflict: "cloud" };
      }
      return { success: false, error: "No game state found" };
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : "Network error",
      };
    }
  }

  /**
   * Save cloud state. Called by orchestrator on auto-save tick + manual triggers.
   *
   * The sync route stores only client-owned settings and requires the
   * server `state_version` the snapshot is based on (`clientStateVersion`).
   * An ordinary version race (live tick / action bumped the version since
   * we last heard it) answers 409 STATE_VERSION_CONFLICT with the server
   * row: we apply that row, adopt its version and retry ONCE with the same
   * snapshot (the server only takes the client-owned fields from it). Only
   * a second consecutive conflict surfaces the MIGRATION_REJECTED banner.
   */
  async save(
    getGameTick: () => number,
    getGameState: () => unknown,
  ): Promise<SyncResult> {
    if (!this.userId) return { success: false, error: "Not authenticated" };
    if (this.isSyncing) return { success: false, error: "Already syncing" };
    // BUG-094 hydration guard: refuse to save until the orchestrator has
    // applied server-loaded state. A stub store (gameTick=0, money=initial)
    // would otherwise violate "Game tick went backwards" and (until 9ac2557d)
    // be persisted by the admin override, wiping the server state.
    // This is also defensive against HMR re-mounts, page reloads, and
    // double-tab races where the JS bundle initializes with stub values
    // before the bootstrap response lands.
    if (!this.isHydrated) {
      return {
        success: false,
        error: "Cloud not yet hydrated — skipping save to prevent state wipe",
      };
    }
    this.isSyncing = true;
    this.notify();
    try {
      // The bootstrap response carries `stateVersion` (applied through the
      // version listener), so this GET is only a fallback for sessions
      // whose base version is still unknown.
      if (this.serverStateVersion === null) {
        const base = await this.refreshBaseFromServer();
        if (!base.success) return base;
      }
      const snapshot = getGameState();
      const first = await this.postSnapshot(snapshot, getGameTick);
      if (first.kind !== "conflict") return first.result;
      if (!first.recovered) {
        this.showConflictBanner();
        return first.result;
      }
      const second = await this.postSnapshot(snapshot, getGameTick);
      if (second.kind === "conflict") {
        this.showConflictBanner();
      }
      return second.result;
    } catch (err) {
      return {
        success: false,
        error: err instanceof Error ? err.message : "Network error",
      };
    } finally {
      this.isSyncing = false;
      this.notify();
    }
  }

  /** GET the server row to learn the current state_version (and apply it). */
  private async refreshBaseFromServer(): Promise<SyncResult> {
    const loaded = await this.load();
    if (!loaded.success || !loaded.data) {
      return {
        success: false,
        error: loaded.error ?? "Could not load server state version",
      };
    }
    if (this.serverStateVersion === null) {
      return { success: false, error: "Server did not return a state version" };
    }
    // Ordering guard applies: a load older than the store is ignored.
    applyServerState(loaded.data, undefined, {
      stateVersion: this.serverStateVersion,
    });
    return { success: true };
  }

  private showConflictBanner(): void {
    this.setBlocked({
      isBlocked: true,
      reason:
        "Your local state was behind the server. Synced to server version.",
      code: "MIGRATION_REJECTED",
      detectedAt: Date.now(),
    });
  }

  private async postSnapshot(
    snapshot: unknown,
    getGameTick: () => number,
  ): Promise<
    | { kind: "done"; result: SyncResult }
    | { kind: "conflict"; recovered: boolean; result: SyncResult }
  > {
    const res = await fetch("/api/game/state/sync", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        userId: this.userId,
        gameState: snapshot,
        clientChecksum: this.serverStateHash || undefined,
        clientStateVersion: this.serverStateVersion ?? undefined,
      }),
    });
    if (res.status === 409) {
      const conflictData = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      if (conflictData.code === "STATE_VERSION_CONFLICT") {
        const recovered = this.recoverFromVersionConflict(conflictData);
        return {
          kind: "conflict",
          recovered,
          result: {
            success: false,
            error: "Server state was newer — synced to server version",
          },
        };
      }
      return {
        kind: "done",
        result: { success: false, error: "Server error: 409" },
      };
    }
    if (res.status >= 400) {
      const body = (await res.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const mapping = mapSaveErrorToBlock(res.status, body);
      if (mapping) {
        this.setBlocked(mapping.blocked);
        return {
          kind: "done",
          result: { success: false, error: mapping.userMessage },
        };
      }
      return {
        kind: "done",
        result: { success: false, error: `Server error: ${res.status}` },
      };
    }
    const data = await res.json();
    const validation = data.validation as
      | {
          isValid?: boolean;
          riskLevel?: "low" | "medium" | "high" | "critical";
          violations?: string[];
        }
      | undefined;
    if (
      data.saved &&
      validation &&
      validation.riskLevel &&
      validation.riskLevel !== "low"
    ) {
      const violationList = Array.isArray(validation.violations)
        ? validation.violations
        : [];
      const summary =
        violationList.length > 0
          ? violationList.join("; ")
          : "No details provided";
      if (validation.riskLevel === "critical") {
        this.setBlocked({
          isBlocked: true,
          reason: `Server validation critical: ${summary}`,
          code: "VALIDATION_FAILED",
          detectedAt: Date.now(),
        });
      }
    }
    if (data.saved) {
      this.setServerAuthority({
        serverStateHash:
          (data.stateHash as string | undefined) ?? this.serverStateHash,
        serverStateVersion:
          (data.stateVersion as number | undefined) ??
          this.serverStateVersion,
        isServerAuthoritative: true,
      });
      this.setBlocked(null);
      const savedAt = Date.now();
      this.lastSyncAt = savedAt;
      this.lastAutoSaveAt = savedAt;
      this.autoSaveWindowStartAt = savedAt;
      this.lastSavedGameTick = getGameTick();
      this.notify();
      return { kind: "done", result: { success: true } };
    }
    return {
      kind: "done",
      result: {
        success: false,
        error: (data.error as string | undefined) || "Save failed",
      },
    };
  }

  /**
   * Apply the server row from a 409 body and adopt its version. Returns
   * true when a new CAS base is known, i.e. a retry can succeed.
   */
  private recoverFromVersionConflict(
    conflictData: Record<string, unknown>,
  ): boolean {
    const serverState = conflictData.serverState as
      | {
          fullState?: Record<string, unknown>;
          stateVersion?: number;
          stateHash?: string;
        }
      | undefined;
    const previousVersion = this.serverStateVersion;
    if (serverState?.fullState) {
      // Server is authoritative. Hydrate the client immediately from the
      // server-provided state so the next save attempt doesn't re-send the
      // same stale tick (which would re-trigger Game-tick-went-backwards
      // and accumulate cheat flags). This was a missing piece that caused
      // guest accounts to auto-lock from infinite stale-save retries.
      // The conflict body is the server's current authoritative row:
      // install it as a new baseline (bypasses the ordering guard).
      // Client-owned settings are the exception: the retry re-sends them
      // and the server stores them, so the store keeps the LOCAL values
      // (latest player intent, including edits made while the save was in
      // flight) instead of flashing back to the server's older copy.
      applyServerState(
        withLocalClientOwnedFields(
          serverState.fullState,
          useGameStore.getState() as unknown as Record<string, unknown>,
        ),
        undefined,
        {
          reset: true,
          stateVersion: serverState.stateVersion ?? null,
        },
      );
      // C5 audit fix: also mark the cloud layer as hydrated.
      // Without this, if the server's fullState is the canonical
      // stub (empty gameTick=0, money=initial), the client's
      // isHydrated is still true from the prior bootstrap, but
      // the local store is now stub — the next save would ship
      // the stub and re-trigger the conflict in a loop.
      const serverTick = serverState.fullState.gameTick;
      this.markHydrated(
        typeof serverTick === "number" ? serverTick : undefined,
      );
    }
    this.setServerAuthority({
      serverStateHash: serverState?.stateHash ?? this.serverStateHash,
      serverStateVersion: serverState?.stateVersion ?? this.serverStateVersion,
      isServerAuthoritative: true,
    });
    return (
      typeof serverState?.stateVersion === "number" &&
      serverState.stateVersion !== previousVersion
    );
  }

  /**
   * Start the auto-save tick. Called by orchestrator when authenticated.
   */
  startAutoSave(
    getGameTick: () => number,
    getGameState: () => unknown,
    onAfterSave?: (tick: number) => void,
  ): void {
    this.stopAutoSave();
    this.autoSaveTimer = setInterval(() => {
      if (this.isSyncing || !this.userId) return;
      const currentGameTick = getGameTick();
      // Tick-driven short-circuit: same tick as last save → no work.
      if (
        this.lastSavedGameTick !== null &&
        this.lastSavedGameTick === currentGameTick
      )
        return;
      // H2 audit fix: wall-clock fallback. If idle for >5min since
      // the last successful save, force one so the server's
      // state_version / last_saved_at reflects current reality and the
      // offline-progress check on reconnect can compute elapsed ticks
      // against an authoritative timestamp.
      //
      // T2 (audit S1): the window starts at hydration, so a fresh session
      // saves ~5 min after bootstrap instead of never. No window (never
      // hydrated) counts as due; save() itself still refuses until
      // hydrated. A wall clock that jumped backwards restarts the window
      // rather than stalling saves until it catches up.
      const now = Date.now();
      const windowStart = this.autoSaveWindowStartAt;
      if (windowStart !== null) {
        const sinceLastSave = now - windowStart;
        if (sinceLastSave < 0) {
          this.autoSaveWindowStartAt = now;
          return;
        }
        if (sinceLastSave < WALL_CLOCK_FORCE_SAVE_MS) return;
      }
      void this.save(getGameTick, getGameState).then((result) => {
        if (result.success) onAfterSave?.(currentGameTick);
      });
    }, AUTO_SAVE_INTERVAL);
  }

  stopAutoSave(): void {
    if (this.autoSaveTimer) {
      clearInterval(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
  }

  /**
   * Phase 5.5: best-effort save triggered on tab close / visibility change.
   *
   * The `isSyncing` guard means concurrent saves (auto-save + manual + unload)
   * cannot collide — at most one in-flight POST at a time. If a save is
   * already running when the unload fires, we return early (the in-flight
   * request will complete or fail on its own).
   *
   * Note: `beforeunload` and `visibilitychange` are synchronous events;
   * the underlying fetch is fire-and-forget. The browser may kill the
   * page before the request completes, in which case the server may or
   * may not receive the save. This is acceptable for an idle game — worst
   * case is the player loses up to 60s of progress (the auto-save window).
   */
  flushSaveOnUnload(
    getGameTick: () => number,
    getGameState: () => unknown,
  ): void {
    if (!this.userId) return;
    if (this.isSyncing) return; // already in flight, don't double up
    const currentGameTick = getGameTick();
    if (
      this.lastSavedGameTick !== null &&
      this.lastSavedGameTick === currentGameTick
    ) {
      return; // nothing new since last save
    }
    // H3 audit fix: use sendBeacon for unload saves when available.
    // sendBeacon is the only fetch variant the browser guarantees to
    // deliver after a tab close (best-effort, no cancel on unload).
    // Falls back to fetch with keepalive when unavailable (older browsers).
    if (
      typeof navigator !== "undefined" &&
      typeof navigator.sendBeacon === "function"
    ) {
      try {
        const payload = JSON.stringify({
          userId: this.userId,
          gameState: getGameState(),
          clientChecksum: this.serverStateHash || undefined,
          clientStateVersion: this.serverStateVersion ?? undefined,
        });
        const blob = new Blob([payload], { type: "application/json" });
        const ok = navigator.sendBeacon("/api/game/state/sync", blob);
        if (ok) {
          // Update the lastSavedGameTick optimistically; the server
          // response won't fire before unload so we don't know if it
          // succeeded, but the next mount's bootstrap will reconcile
          // via STATE_VERSION_CONFLICT or a normal load.
          // T2 (audit S3): the beacon is a sync point too — stamp the
          // sync marker alongside the auto-save markers and notify so
          // subscribers see it.
          const flushedAt = Date.now();
          this.lastSyncAt = flushedAt;
          this.lastAutoSaveAt = flushedAt;
          this.autoSaveWindowStartAt = flushedAt;
          this.lastSavedGameTick = currentGameTick;
          this.notify();
          return;
        }
        // sendBeacon returned false (payload too large or quota). Fall
        // through to the fetch keepalive path.
      } catch {
        // best-effort; fall through
      }
    }
    // Fire-and-forget. We don't await — caller is a sync event handler.
    void this.save(getGameTick, getGameState);
  }
}

function mapLoadErrorToBlock(
  status: number,
  body: Record<string, unknown>,
): { blocked: CloudBlockState; userMessage: string } | null {
  if (status === 401 || status === 403) {
    const code =
      (body.code as string) === "ACCOUNT_LOCKED"
        ? "ACCOUNT_LOCKED"
        : "ACCESS_DENIED";
    return {
      blocked: {
        isBlocked: true,
        reason: (body.message as string) || "Access denied",
        code,
        detectedAt: Date.now(),
      },
      userMessage: (body.message as string) || "Access denied",
    };
  }
  return null;
}

function mapSaveErrorToBlock(
  status: number,
  body: Record<string, unknown>,
): { blocked: CloudBlockState; userMessage: string } | null {
  if (status === 401) {
    return {
      blocked: {
        isBlocked: true,
        reason: "Session expired. Please sign in again.",
        code: "SESSION_EXPIRED",
        detectedAt: Date.now(),
      },
      userMessage: "Session expired",
    };
  }
  if (status === 403) {
    const code =
      (body.code as string) === "ACCOUNT_LOCKED"
        ? "ACCOUNT_LOCKED"
        : "ACCESS_DENIED";
    return {
      blocked: {
        isBlocked: true,
        reason: (body.message as string) || "Access denied",
        code,
        detectedAt: Date.now(),
      },
      userMessage: (body.message as string) || "Access denied",
    };
  }
  return null;
}
