// ============================================
// serverClockStore — client-side record of the latest server UTC sample
// (SERVER_TIME_AUDIT D4).
//
// Fed by responses the client already receives (no new endpoint, no extra
// request):
//   - POST /api/game/session/heartbeat → JSON `serverTime` (ISO, every
//     visible tab of a signed-in player, immediately and every 30 s);
//   - POST /api/game/state/live-tick → HTTP `Date` header (leader tab).
//
// The anchor pairs the server timestamp with `performance.now()` (a
// monotonic clock) so the header's world clock never reads the device
// wall clock (`Date.now()`), which can be skewed or changed by the user.
// Display only — no gameplay or economy logic may depend on it.
// ============================================

import {
  buildServerClockAnchor,
  type ServerClockAnchor,
} from "./headerClockMath";

type SampleSource = "body" | "dateHeader";

let anchor: ServerClockAnchor | null = null;
let anchorSource: SampleSource | null = null;
const listeners = new Set<() => void>();

/** Current anchor (stable reference until the next sample). */
export function getServerClockAnchor(): ServerClockAnchor | null {
  return anchor;
}

/** `useSyncExternalStore` subscribe function. */
export function subscribeServerClock(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function setAnchor(
  next: ServerClockAnchor | null,
  source: SampleSource,
): boolean {
  if (next == null) return false;
  // A millisecond-precision body sample is never replaced by a
  // whole-second `Date` header sample.
  if (source === "dateHeader" && anchorSource === "body") return false;
  anchor = next;
  anchorSource = source;
  for (const listener of listeners) listener();
  return true;
}

// Strict ISO-8601 instant with an explicit offset (Z or ±HH:MM). Same
// shapes `src/lib/auth/serverTime.ts` accepts; `Date.parse` handles them.
const SERVER_ISO_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** Parse a server ISO timestamp to epoch ms, or null when malformed. */
export function parseServerIsoMs(value: unknown): number | null {
  if (typeof value !== "string" || !SERVER_ISO_RE.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Record a server timestamp carried in a JSON body (millisecond precision).
 * Ignores malformed values (keeps the previous anchor).
 */
export function recordServerIsoSample(
  serverIso: unknown,
  sentAtPerfMs: number,
  receivedAtPerfMs: number,
): boolean {
  const serverUtcMs = parseServerIsoMs(serverIso);
  if (serverUtcMs == null) return false;
  return setAnchor(
    buildServerClockAnchor({ serverUtcMs, sentAtPerfMs, receivedAtPerfMs }),
    "body",
  );
}

/**
 * Record the HTTP `Date` response header (RFC 7231, whole seconds).
 * Ignores a missing / malformed header (keeps the previous anchor) and
 * never replaces a millisecond-precision body sample.
 */
export function recordServerDateHeaderSample(
  dateHeader: string | null | undefined,
  sentAtPerfMs: number,
  receivedAtPerfMs: number,
): boolean {
  if (typeof dateHeader !== "string" || dateHeader.trim() === "") return false;
  const serverUtcMs = Date.parse(dateHeader);
  if (!Number.isFinite(serverUtcMs)) return false;
  return setAnchor(
    buildServerClockAnchor({
      serverUtcMs,
      sentAtPerfMs,
      receivedAtPerfMs,
      resolutionMs: 1000,
    }),
    "dateHeader",
  );
}

/** Test-only: reset module state between tests. */
export function resetServerClockForTests(): void {
  anchor = null;
  anchorSource = null;
  listeners.clear();
}
