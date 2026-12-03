"use client";

// ============================================
// useDailyRewardSchedule — client view of the daily-reward claim rule.
//
// Feeds the shared pure rule `getClaimableDailyReward` (the same function
// the server validator uses) with:
//   - the server-owned `loginStreak` from the store;
//   - today's UTC date derived from the latest SERVER time sample
//     (serverClockStore: heartbeat `serverTime` body / live-tick `Date`
//     header) advanced by the monotonic clock. The device wall clock
//     (`Date.now()`) is never read.
//   - the runtime reward template (`WEEKLY_DAILY_REWARDS`). Callers that
//     must re-render when runtime config loads call `useConfigVersion()`.
//
// Until the first server time sample arrives, `todayUtc` is null and the
// schedule is `time_unavailable` (no claim button, no popup). The server
// remains the authority: a claim is re-validated against the DB clock.
// ============================================

import { useEffect, useState, useSyncExternalStore } from "react";
import { useGameStore } from "@/lib/game/state/store";
import { WEEKLY_DAILY_REWARDS } from "@/lib/game/config/configCache";
import {
  getClaimableDailyReward,
  utcDateKeyFromMs,
  type DailyRewardSchedule,
} from "@/lib/game/progression/dailyRewards/dailyRewardSchedule";
import {
  getServerClockAnchor,
  subscribeServerClock,
} from "./worldClock/serverClockStore";
import {
  serverUtcNowMs,
  type ServerClockAnchor,
} from "./worldClock/headerClockMath";

/** Re-derive the UTC date this often so the day rollover is noticed. */
const DATE_RECHECK_MS = 60_000;

function getNullAnchor(): null {
  return null;
}

/**
 * UTC date (YYYY-MM-DD) of the server's current time, or null when no
 * server time sample has been received yet. Pure; exported for tests.
 */
export function serverUtcDateKey(
  anchor: ServerClockAnchor | null,
  nowPerfMs: number | null,
): string | null {
  if (anchor == null) return null;
  // A reading taken before the anchor arrived is stale: use the anchor
  // instant itself instead of extrapolating backwards.
  const perfMs =
    nowPerfMs != null && Number.isFinite(nowPerfMs) && nowPerfMs >= anchor.perfMs
      ? nowPerfMs
      : anchor.perfMs;
  return utcDateKeyFromMs(serverUtcNowMs(anchor, perfMs));
}

/** Server-anchored UTC date key; null until a server time sample exists. */
export function useServerUtcDateKey(): string | null {
  const anchor = useSyncExternalStore(
    subscribeServerClock,
    getServerClockAnchor,
    getNullAnchor,
  );
  const [nowPerfMs, setNowPerfMs] = useState<number | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const update = (): void => setNowPerfMs(performance.now());
    const onVisibilityChange = (): void => {
      if (document.visibilityState === "visible") update();
    };
    const intervalId = window.setInterval(update, DATE_RECHECK_MS);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  return serverUtcDateKey(anchor, nowPerfMs);
}

export interface DailyRewardScheduleView {
  /** Server-anchored UTC date, or null while unknown. */
  todayUtc: string | null;
  schedule: DailyRewardSchedule;
}

/** Which daily reward is claimable right now (same rule as the server). */
export function useDailyRewardSchedule(): DailyRewardScheduleView {
  const loginStreak = useGameStore((s) => s.loginStreak);
  const todayUtc = useServerUtcDateKey();
  return {
    todayUtc,
    schedule: getClaimableDailyReward(loginStreak, todayUtc, WEEKLY_DAILY_REWARDS),
  };
}
