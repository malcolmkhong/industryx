'use client';

import { useEffect, useRef } from 'react';

export interface VisibilityPollingOptions {
  /** Base delay between polls while healthy. */
  intervalMs: number;
  /** Upper bound for the exponential backoff after failures. */
  maxBackoffMs?: number;
  /** Run one poll immediately on mount (default true). */
  immediate?: boolean;
  /** Disable polling entirely (default true). */
  enabled?: boolean;
}

/**
 * Delay before the next poll: `intervalMs` when healthy, doubling per
 * consecutive failure, capped at `maxBackoffMs`.
 */
export function nextPollDelay(
  consecutiveFailures: number,
  intervalMs: number,
  maxBackoffMs: number,
): number {
  if (consecutiveFailures <= 0) return intervalMs;
  const exp = Math.min(consecutiveFailures, 10);
  return Math.min(intervalMs * 2 ** exp, maxBackoffMs);
}

/**
 * Central polling primitive for read-only views.
 *
 * - `poll` resolves `true` on success, `false` on failure (or throws).
 * - Self-scheduling timeout: never overlaps requests.
 * - Paused while the tab is hidden; resumes (immediately if overdue)
 *   when the tab becomes visible again.
 * - Exponential backoff on failure, reset on success.
 *
 * The latest `poll` is read through a ref, so callers need not memoize it.
 */
export function useVisibilityPolling(
  poll: () => Promise<boolean>,
  {
    intervalMs,
    maxBackoffMs = intervalMs * 8,
    immediate = true,
    enabled = true,
  }: VisibilityPollingOptions,
): void {
  const pollRef = useRef(poll);
  useEffect(() => {
    pollRef.current = poll;
  }, [poll]);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let failures = 0;
    let lastPollAt = 0;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = (delay: number) => {
      clearTimer();
      if (cancelled || document.visibilityState !== 'visible') return;
      timer = setTimeout(() => void run(), delay);
    };

    function finishRun(ok: boolean) {
      inFlight = false;
      failures = ok ? 0 : failures + 1;
      schedule(nextPollDelay(failures, intervalMs, maxBackoffMs));
    }

    const run = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      lastPollAt = Date.now();
      let ok: boolean;
      try {
        ok = await pollRef.current();
      } catch {
        ok = false;
      }
      if (!cancelled) finishRun(ok);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        clearTimer();
        return;
      }
      const due = nextPollDelay(failures, intervalMs, maxBackoffMs);
      schedule(Math.max(0, due - (Date.now() - lastPollAt)));
    };

    if (immediate) {
      void run();
    } else {
      lastPollAt = Date.now();
      schedule(intervalMs);
    }
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [enabled, intervalMs, maxBackoffMs, immediate]);
}
