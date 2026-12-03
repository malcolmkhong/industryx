/**
 * Server-owned trade counter helpers.
 *
 * `stats.tradesCompleted` is incremented only by the server-authoritative
 * trade route, inside the same state_version-guarded write as the trade.
 */

export type NextTradesCompletedResult =
  | { ok: true; next: number }
  | { ok: false; value: unknown };

/** True for a finite, non-negative integer counter value. */
export function isValidTradesCompleted(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * Compute the next `tradesCompleted` value from a persisted `stats` blob.
 * - stats missing / not an object, or counter missing → starts at 0 → 1.
 * - counter present but not a non-negative integer → fail closed.
 */
export function nextTradesCompleted(stats: unknown): NextTradesCompletedResult {
  if (!stats || typeof stats !== 'object' || Array.isArray(stats)) {
    return { ok: true, next: 1 };
  }
  const current = (stats as Record<string, unknown>).tradesCompleted;
  if (current === undefined || current === null) {
    return { ok: true, next: 1 };
  }
  if (!isValidTradesCompleted(current)) {
    return { ok: false, value: current };
  }
  return { ok: true, next: current + 1 };
}
