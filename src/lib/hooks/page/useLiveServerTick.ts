"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@/components/providers/AuthProvider";
import { getOrchestratorStateSnapshot } from "@/lib/auth/orchestrator/registry";
import { createDeviceIdStorage } from "@/lib/auth/orchestrator/storage";
import { applyServerState, useGameStore } from "@/lib/game/state/store";
import { readResponseStateVersion } from "@/lib/game/state/serverStateOrdering";
import type { ProductionSnapshot } from "@/lib/game/production/productionCalculator";
import { startTickLeaderLease } from "./liveTick/tickLeaderLease";
import { startUserActivityMonitor } from "./liveTick/userActivityMonitor";
import { recordServerDateHeaderSample } from "./worldClock/serverClockStore";

const LIVE_TICK_INTERVAL_MS = 10_000;
const LIVE_TICK_BACKOFF_MAX_MS = 160_000;
/**
 * 409 ELAPSED_TICK_CONFLICT: another request (action, other tab) won the
 * elapsed-tick CAS a moment ago. Retryable right away — no 5xx backoff.
 */
const LIVE_TICK_CONFLICT_RETRY_MS = 2_000;
/**
 * No pointer / keyboard / focus / visibility input for this long (on the
 * monotonic clock) = AFK. Polling pauses; offline progress settles the
 * gap later and any input resumes polling on the next round.
 */
const AFK_THRESHOLD_MS = 5 * 60_000;

interface LiveTickResponse {
  newState?: Record<string, unknown>;
  ticksApplied?: number;
  /**
   * ProductionSnapshot matched to `newState`. `null` when no ticks were
   * applied (e.g., sub-second interval). When present, the store MUST
   * install it alongside `newState` so UI consumers refresh rates.
   */
  productionSnapshot?: ProductionSnapshot | null;
}

function readPersistentDeviceId(): string | null {
  try {
    const storage = typeof window === "undefined" ? null : window.localStorage;
    return createDeviceIdStorage(storage).get();
  } catch {
    return null;
  }
}

/**
 * Polls the server-authoritative live tick while the game is open.
 *
 * Gates (time audit T2 / T12):
 *   - starts once the store holds server state (`hydrated`) and an
 *     identity (user or guest device) exists — NOT on the cloud-save
 *     marker, which bootstrap never sets;
 *   - one polling tab per browser via a heartbeat lease
 *     (`liveTick/tickLeaderLease`), so a closed/hidden leader is replaced;
 *   - pauses while the tab is hidden or the player is AFK, where AFK is
 *     real input inactivity on a monotonic clock (immune to wall-clock
 *     jumps).
 *
 * Backoff state lives for the lifetime of the identity: the effect only
 * restarts when the user, device or hydration state changes.
 */
export function useLiveServerTick(): void {
  const { user, deviceId } = useAuth();
  const hydrated = useGameStore((s) => s.hydrated);
  const userId = user?.id ?? null;
  const inFlightRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    // T2: wait until the store mirrors server state (bootstrap applied).
    if (!hydrated) return undefined;

    let cancelled = false;
    let timeoutHandle: number | null = null;
    // HIGH-1 fix (2026-07-14): exponential backoff on 429/5xx so we do
    // not hammer the server (which is already over budget) and do not
    // waste client CPU + bandwidth. Reset on success. Other non-ok
    // responses (4xx client errors) do NOT escalate — they will not
    // resolve themselves by retrying faster.
    let failureStreak = 0;

    const activity = startUserActivityMonitor();

    const scheduleNext = (delayMs: number): void => {
      if (cancelled) return;
      if (timeoutHandle !== null) {
        window.clearTimeout(timeoutHandle);
      }
      timeoutHandle = window.setTimeout(() => {
        timeoutHandle = null;
        void settleServerTime();
      }, delayMs);
    };

    // T12: cross-tab heartbeat lease. Only the leader polls; followers
    // take over when the lease lapses, on release (pagehide) or when a
    // visible tab sees a hidden leader. Taking over from another tab polls
    // promptly unless we are backing off; the initial claim waits for the
    // first scheduled round.
    let firstRoundStarted = false;
    const lease = startTickLeaderLease({
      onChange: (isLeader) => {
        if (cancelled || !isLeader || !firstRoundStarted) return;
        if (failureStreak > 0 || inFlightRef.current) return;
        scheduleNext(0);
      },
    });

    const settleServerTime = async (): Promise<void> => {
      if (cancelled) return;
      firstRoundStarted = true;
      if (inFlightRef.current) return;
      if (!lease.isLeader()) {
        scheduleNext(LIVE_TICK_INTERVAL_MS);
        return;
      }
      if (document.visibilityState !== "visible") {
        // Tab hidden — re-check shortly, do not advance backoff.
        scheduleNext(LIVE_TICK_INTERVAL_MS);
        return;
      }
      if (activity.idleMs() > AFK_THRESHOLD_MS) {
        // AFK — skip this round. The offline-progress check settles the
        // gap on return; input resumes polling on the next round.
        scheduleNext(LIVE_TICK_INTERVAL_MS);
        return;
      }

      const snapshot = getOrchestratorStateSnapshot();
      const activeUserId = userId ?? snapshot.userId;
      const activeDeviceId =
        deviceId ?? snapshot.deviceId ?? readPersistentDeviceId();
      if (!activeUserId && !activeDeviceId) {
        scheduleNext(LIVE_TICK_INTERVAL_MS);
        return;
      }

      inFlightRef.current = true;
      // Definitely assigned after try/catch: the try block sets
      // `status = response.status` and the catch block sets `status = 0`.
      let status: number;
      try {
        const sentAtPerfMs = performance.now();
        const response = await fetch("/api/game/state/live-tick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceId: activeDeviceId }),
          credentials: "same-origin",
        });
        status = response.status;
        if (response.ok) {
          failureStreak = 0;
          // SERVER_TIME_AUDIT D4: the response Date header anchors the
          // header world clock in the polling tab (display only).
          recordServerDateHeaderSample(
            response.headers?.get("date"),
            sentAtPerfMs,
            performance.now(),
          );
          const data = (await response.json()) as LiveTickResponse;
          // Stale-response guard: the identity changed or the hook
          // unmounted while the request was in flight.
          if (
            !cancelled &&
            typeof data.ticksApplied === "number" &&
            data.ticksApplied > 0 &&
            data.newState
          ) {
            // The store drops it if a newer state (action response) has
            // already been applied (T11 ordering guard).
            applyServerState(data.newState, data.productionSnapshot, {
              stateVersion:
                readResponseStateVersion(data) ??
                readResponseStateVersion(data.newState),
            });
          }
        }
      } catch (err: unknown) {
        // Network error — treat like 5xx for backoff purposes.
        console.warn("[useLiveServerTick] server tick failed:", err);
        status = 0;
      } finally {
        // Safe under JS's single-threaded model: nothing runs between the
        // `if (inFlightRef.current) return` read and this write.
        // eslint-disable-next-line require-atomic-updates
        inFlightRef.current = false;
      }

      // Compute next delay. 429 / 5xx / network errors escalate; a 409
      // elapsed-tick CAS conflict retries soon; everything else (including
      // 200) stays at the base interval.
      let nextDelay = LIVE_TICK_INTERVAL_MS;
      if (status === 409) {
        nextDelay = LIVE_TICK_CONFLICT_RETRY_MS;
      } else if (status === 429 || status === 0 || status >= 500) {
        failureStreak = Math.min(failureStreak + 1, 6);
        nextDelay = Math.min(
          LIVE_TICK_INTERVAL_MS * 2 ** failureStreak,
          LIVE_TICK_BACKOFF_MAX_MS,
        );
      }
      scheduleNext(nextDelay);
    };

    // First round after one interval: bootstrap just delivered fresh
    // server state, and the offline-progress check gets to settle the
    // absence first (it reports what was earned while away).
    scheduleNext(LIVE_TICK_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timeoutHandle !== null) {
        window.clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      lease.stop();
      activity.stop();
    };
  }, [deviceId, userId, hydrated]);
}
