"use client";

// ============================================
// useHeaderClock — drives the header "World time HH:MM · tick N" display
// (SERVER_TIME_AUDIT D4). Math lives in `headerClockMath.ts`; this hook
// only owns the clock reads and re-render cadence.
//
//   - Re-renders once per second while the tab is visible (paused when
//     hidden, like `usePerSecondTick`).
//   - Every new server `gameTick` (live-tick / action response) re-anchors
//     the tick interpolation at the monotonic time it arrived, so the
//     per-second counter resets on each server update and advances at the
//     player's game speed.
//   - World time comes from `serverClockStore` (server UTC sample +
//     monotonic elapsed time). It never reads `Date.now()`.
//
// Display only — nothing here feeds gameplay or economy logic.
// ============================================

import { useEffect, useState, useSyncExternalStore } from "react";
import { useGameStore } from "@/lib/game/state/store";
import {
  computeHeaderClock,
  type HeaderClockReading,
  type TickAnchor,
} from "./headerClockMath";
import {
  getServerClockAnchor,
  subscribeServerClock,
} from "./serverClockStore";

interface ClockFrame {
  readonly tickAnchor: TickAnchor | null;
  readonly nowPerfMs: number | null;
}

const EMPTY_FRAME: ClockFrame = { tickAnchor: null, nowPerfMs: null };

function getNullAnchor(): null {
  return null;
}

export function useHeaderClock(intervalMs = 1000): HeaderClockReading {
  const gameTick = useGameStore((s) => s.gameTick);
  const gameSpeed = useGameStore((s) => s.gameSpeed);
  const serverAnchor = useSyncExternalStore(
    subscribeServerClock,
    getServerClockAnchor,
    getNullAnchor,
  );
  const [frame, setFrame] = useState<ClockFrame>(EMPTY_FRAME);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;

    let cancelled = false;

    // Advance "now"; (re-)anchor when the store holds a tick we have not
    // anchored yet (first frame after mount).
    const onFrame = (): void => {
      if (cancelled) return;
      const nowPerfMs = performance.now();
      const tick = useGameStore.getState().gameTick;
      setFrame((prev) =>
        prev.tickAnchor != null && prev.tickAnchor.tick === tick
          ? { tickAnchor: prev.tickAnchor, nowPerfMs }
          : { tickAnchor: { tick, receivedAtPerfMs: nowPerfMs }, nowPerfMs },
      );
    };

    // A new server tick resets the interpolation at its arrival time.
    const unsubscribe = useGameStore.subscribe((state, prev) => {
      if (cancelled || state.gameTick === prev.gameTick) return;
      const nowPerfMs = performance.now();
      setFrame({
        tickAnchor: { tick: state.gameTick, receivedAtPerfMs: nowPerfMs },
        nowPerfMs,
      });
    });

    let intervalId: number | null = null;
    const stop = (): void => {
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };
    const start = (): void => {
      stop();
      if (document.visibilityState !== "visible") return;
      intervalId = window.setInterval(onFrame, intervalMs);
    };

    const onVisibilityChange = (): void => {
      if (document.visibilityState === "visible") onFrame();
      start();
    };

    const kickoff = window.setTimeout(onFrame, 0);
    start();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cancelled = true;
      window.clearTimeout(kickoff);
      stop();
      unsubscribe();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [intervalMs]);

  return computeHeaderClock({
    gameTick,
    gameSpeed,
    tickAnchor: frame.tickAnchor,
    serverAnchor,
    nowPerfMs: frame.nowPerfMs,
  });
}
