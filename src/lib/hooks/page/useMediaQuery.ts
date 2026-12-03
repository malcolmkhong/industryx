'use client';

import { useCallback, useSyncExternalStore } from 'react';

/** Tailwind's default `lg` breakpoint (64rem). Keep in sync with `lg:` usage. */
export const LG_BREAKPOINT_QUERY = '(min-width: 64rem)';

/**
 * Subscribes to a CSS media query. SSR-safe via useSyncExternalStore:
 * the server snapshot returns `serverFallback`, the client reads
 * `matchMedia` synchronously and re-renders on change.
 */
export function useMediaQuery(query: string, serverFallback = false): boolean {
  const subscribe = useCallback(
    (callback: () => void) => {
      const mq = window.matchMedia(query);
      mq.addEventListener('change', callback);
      return () => mq.removeEventListener('change', callback);
    },
    [query],
  );
  const getSnapshot = useCallback(() => window.matchMedia(query).matches, [query]);
  const getServerSnapshot = useCallback(() => serverFallback, [serverFallback]);
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
