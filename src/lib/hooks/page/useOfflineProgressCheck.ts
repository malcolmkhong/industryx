import { useEffect, useRef, useState } from "react";
import { useGameStore, applyServerState } from "@/lib/game/state/store";
import { readResponseStateVersion } from "@/lib/game/state/serverStateOrdering";
import { useAuth } from "@/components/providers/AuthProvider";
import type { ProductionSnapshot } from "@/lib/game/production/productionCalculator";

export interface OfflineProgressData {
  resources: Record<string, number>;
  /** Cash credited to the wallet while away. */
  money: number;
  /** Payouts accrued to pendingPayout (awaiting collection) while away. */
  pendingPayout?: number;
  ticksElapsed: number;
}

/** Server-computed earnings of the offline settlement (offline-progress route). */
interface OfflineSummary {
  ticksApplied?: number;
  elapsedMs?: number;
  moneyEarned?: number;
  pendingPayoutEarned?: number;
  resourcesEarned?: Record<string, number>;
  settledAt?: string;
}

interface OfflineProgressResponse {
  newState?: { money?: number; resources?: Record<string, number> } & Record<
    string,
    unknown
  >;
  ticksApplied?: number;
  elapsedSeconds?: number;
  productionSnapshot?: ProductionSnapshot | null;
  /** `null` = nothing settled (no dialog). Absent = older server build. */
  offlineSummary?: OfflineSummary | null;
}

function positiveFinite(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Build dialog data from the server summary; null when nothing was earned. */
function dialogFromSummary(
  summary: OfflineSummary,
  fallbackSeconds: number | undefined,
): OfflineProgressData | null {
  const money = positiveFinite(summary.moneyEarned);
  const pendingPayout = positiveFinite(summary.pendingPayoutEarned);
  const resources: Record<string, number> = {};
  for (const [key, value] of Object.entries(summary.resourcesEarned ?? {})) {
    const earned = positiveFinite(value);
    if (earned > 0.01) resources[key] = earned;
  }
  if (money <= 0 && pendingPayout <= 0 && Object.keys(resources).length === 0) {
    return null;
  }
  const elapsedSeconds =
    typeof summary.elapsedMs === "number" && Number.isFinite(summary.elapsedMs)
      ? Math.floor(summary.elapsedMs / 1000)
      : undefined;
  return {
    money,
    ...(pendingPayout > 0 ? { pendingPayout } : {}),
    resources,
    ticksElapsed:
      elapsedSeconds ?? fallbackSeconds ?? positiveFinite(summary.ticksApplied),
  };
}

/** Legacy path (server without `offlineSummary`): diff against the store. */
function dialogFromDiff(
  beforeMoney: number,
  beforeResources: Record<string, number>,
  result: OfflineProgressResponse,
): OfflineProgressData | null {
  const newState = result.newState ?? {};
  const money = Math.max(0, (Number(newState.money) || 0) - beforeMoney);
  const resources: Record<string, number> = {};
  const newResources = newState.resources ?? {};
  for (const k of Object.keys(beforeResources)) {
    const earned = (Number(newResources[k]) || 0) - (beforeResources[k] ?? 0);
    if (earned > 0.01) resources[k] = earned;
  }
  if (money <= 0 && Object.keys(resources).length === 0) return null;
  return {
    money,
    resources,
    ticksElapsed: result.elapsedSeconds ?? result.ticksApplied ?? 0,
  };
}

// Once per session per user (after auth + bootstrap hydration), asks the
// server to settle the time the player was away. Server is authoritative:
// it runs the same tick engine as live settlement, persists the result and
// returns `offlineSummary` (what was earned). The dialog shows that summary
// — not a client before/after diff, because an earlier action or live
// tick may already have credited part of the money.
//
// Single flow for all signed-in profiles:
//   - Supabase authenticated user (OAuth / Google / GitHub)
//   - Anonymous guest (created by /api/auth/guest/quickstart on first visit)
//
// T2: gated on the store being hydrated by bootstrap, not on the cloud
// sync marker (bootstrap never set it, so the check never ran).
// T10: the request is NOT tied to effect re-runs. The server has already
// persisted the settlement when it answers, so the result is applied
// whenever the same user is still signed in and the hook is mounted; it is
// only dropped on unmount or user change.
export function useOfflineProgressCheck(): {
  offlineData: OfflineProgressData | null;
  setOfflineData: React.Dispatch<React.SetStateAction<OfflineProgressData | null>>;
  offlineDialogOpen: boolean;
  setOfflineDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
} {
  const [offlineData, setOfflineData] = useState<OfflineProgressData | null>(null);
  const [offlineDialogOpen, setOfflineDialogOpen] = useState(false);
  const { user } = useAuth();
  const hydrated = useGameStore((s) => s.hydrated);
  const userId = user?.id ?? null;
  // User ids the check already ran for in this session (one check per user).
  const checkedUserIdsRef = useRef<Set<string>>(new Set());
  // Latest user id + mount state, read when the response arrives.
  const currentUserIdRef = useRef<string | null>(userId);
  const mountedRef = useRef(false);

  useEffect(() => {
    currentUserIdRef.current = userId;
  }, [userId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    // Only signed-out users skip entirely; both anon and OAuth users
    // have a Supabase session that the server route accepts.
    if (!userId || !hydrated) return;
    if (checkedUserIdsRef.current.has(userId)) return;
    checkedUserIdsRef.current.add(userId);
    const requestUserId = userId;

    const isStillRelevant = (): boolean =>
      mountedRef.current && currentUserIdRef.current === requestUserId;

    void (async () => {
      try {
        // Pre-request store snapshot, only for the legacy diff path.
        const beforeState = useGameStore.getState();
        const beforeMoney = Number(beforeState.money) || 0;
        const beforeResources: Record<string, number> = {
          ...(beforeState.resources as Record<string, number>),
        };

        const r = await fetch("/api/game/state/offline-progress", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({}),
          credentials: "same-origin",
        });
        if (!r.ok) return;
        const result = (await r.json()) as OfflineProgressResponse;
        if (!result || !isStillRelevant()) return;

        // Apply the server-authoritative state (also when nothing was
        // settled: it carries the current version). The store ignores it
        // if a newer state already arrived (T11 ordering guard).
        if (result.newState) {
          try {
            applyServerState(
              result.newState,
              result.productionSnapshot ?? null,
              {
                stateVersion:
                  readResponseStateVersion(result) ??
                  readResponseStateVersion(result.newState),
              },
            );
          } catch (err) {
            console.warn("[useOfflineProgressCheck] applyServerState failed:", err);
            return;
          }
        }

        let dialog: OfflineProgressData | null = null;
        if (result.offlineSummary !== undefined) {
          dialog = result.offlineSummary
            ? dialogFromSummary(result.offlineSummary, result.elapsedSeconds)
            : null;
        } else if (
          result.newState &&
          typeof result.ticksApplied === "number" &&
          result.ticksApplied > 0
        ) {
          dialog = dialogFromDiff(beforeMoney, beforeResources, result);
        }
        if (dialog) {
          setOfflineData(dialog);
          setOfflineDialogOpen(true);
        }
      } catch (err) {
        console.warn("[useOfflineProgressCheck] server offline POST failed:", err);
      }
    })();
    // No cleanup: the request must outlive effect re-runs (T10). Unmount
    // and user change are handled by isStillRelevant().
  }, [userId, hydrated]);

  return { offlineData, setOfflineData, offlineDialogOpen, setOfflineDialogOpen };
}
