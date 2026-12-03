import { useEffect, useState } from "react";

/**
 * Returns an index in `[0, length)` that advances every `intervalMs`
 * while the tab is visible. Used by display-only carousels such as the
 * header news tickers.
 *
 * - No timer runs when `length < 2` (nothing to rotate), so idle
 *   consumers do not re-render.
 * - Pauses while the tab is hidden, mirroring `usePerSecondTick`.
 * - The returned index is always clamped to the current `length`, so a
 *   shrinking list never yields an out-of-range index.
 *
 * NOT used for any server-authoritative logic — display only.
 */
export function useRotatingIndex(length: number, intervalMs: number): number {
  const [index, setIndex] = useState(0);
  const active = length >= 2;

  useEffect(() => {
    if (!active || typeof window === "undefined") return undefined;

    const startInterval = (): (() => void) => {
      if (document.visibilityState !== "visible") return () => {};
      const id = window.setInterval(() => {
        setIndex((i) => (i + 1) % length);
      }, intervalMs);
      return () => window.clearInterval(id);
    };

    let cleanup = startInterval();
    const onVisibilityChange = (): void => {
      cleanup();
      cleanup = startInterval();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      cleanup();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [active, length, intervalMs]);

  return length > 0 ? Math.min(index, length - 1) : 0;
}
