/**
 * User-activity tracker for live-tick AFK gating (time audit T12).
 *
 * The previous AFK gate measured time since the last cloud SAVE with the
 * wall clock, so an active player stopped receiving server ticks once the
 * last save was 5 min old, and clock jumps either stopped or froze
 * polling. This tracker records real input (pointer, keyboard, wheel,
 * touch, tab becoming visible, window focus) on a monotonic clock.
 *
 * Listeners are passive and the timestamp write is throttled, so a
 * pointermove storm costs one clock read per event at most.
 */

export const USER_ACTIVITY_EVENTS = [
  "pointerdown",
  "pointermove",
  "keydown",
  "wheel",
  "touchstart",
  "focus",
] as const;

/** Minimum gap between two recorded activity timestamps. */
export const USER_ACTIVITY_THROTTLE_MS = 1_000;

export interface UserActivityMonitorOptions {
  /** Monotonic clock. Defaults to `performance.now()`. */
  now?: () => number;
  /** Target for input events. Defaults to `window`. */
  target?: EventTarget | null;
  /** Target for visibilitychange. Defaults to `document`. */
  visibilityTarget?: EventTarget | null;
  isVisible?: () => boolean;
}

export interface UserActivityMonitor {
  /** Milliseconds since the last recorded activity (monotonic, never < 0). */
  idleMs(): number;
  /** Record activity now (e.g. on mount). */
  touch(): void;
  stop(): void;
}

function defaultNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function startUserActivityMonitor(
  options: UserActivityMonitorOptions = {},
): UserActivityMonitor {
  const now = options.now ?? defaultNow;
  const target =
    options.target !== undefined
      ? options.target
      : typeof window !== "undefined"
        ? window
        : null;
  const visibilityTarget =
    options.visibilityTarget !== undefined
      ? options.visibilityTarget
      : typeof document !== "undefined"
        ? document
        : null;
  const isVisible =
    options.isVisible ??
    (() => typeof document === "undefined" || document.visibilityState === "visible");

  // Mounting the game counts as activity.
  let lastActivityAt = now();

  const record = (): void => {
    const t = now();
    if (t - lastActivityAt >= USER_ACTIVITY_THROTTLE_MS || t < lastActivityAt) {
      lastActivityAt = t;
    }
  };
  const onVisibility = (): void => {
    if (isVisible()) lastActivityAt = now();
  };

  const listenerOptions: AddEventListenerOptions = { passive: true };
  for (const type of USER_ACTIVITY_EVENTS) {
    target?.addEventListener(type, record, listenerOptions);
  }
  visibilityTarget?.addEventListener("visibilitychange", onVisibility);

  return {
    idleMs: () => Math.max(0, now() - lastActivityAt),
    touch: () => {
      lastActivityAt = now();
    },
    stop: () => {
      for (const type of USER_ACTIVITY_EVENTS) {
        target?.removeEventListener(type, record, listenerOptions);
      }
      visibilityTarget?.removeEventListener("visibilitychange", onVisibility);
    },
  };
}
