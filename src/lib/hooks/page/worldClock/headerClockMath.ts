// ============================================
// headerClockMath — pure math behind the header clock (SERVER_TIME_AUDIT D4).
//
// The header shows two different things side by side:
//
//   1. "World time" (HH:MM) — a SHARED clock. Every player sees the same
//      value at the same real instant. It is the server's UTC time,
//      estimated on the client from the last server time sample plus the
//      monotonic time (`performance.now()`) elapsed since that sample.
//      It never depends on the player's own `gameTick` (per player, starts
//      at account creation, runs at the player's speed) nor on the device
//      wall clock (`Date.now()`, which may be skewed).
//
//   2. "tick N" — the player's OWN game tick, interpolated between server
//      updates: last server `gameTick` + real seconds since it arrived ×
//      the server tick rate at the player's game speed. The anchor resets
//      every time a new server `gameTick` arrives, so client-side
//      extrapolation error never accumulates.
//
// All functions are pure (no clock reads) so they are unit-testable; the
// React hook `useHeaderClock` owns the clock reads.
// ============================================

import { TICKS_PER_SECOND } from "@/lib/utils/time";

/** Game speeds the server accepts (SEC-010). Mirrors elapsedTickSettlement. */
export const ALLOWED_DISPLAY_GAME_SPEEDS: readonly number[] = [1, 2, 5, 10];

/**
 * Upper bound on how far the tick display extrapolates past the last
 * server update. Live ticks arrive every ~10 s; beyond this window the
 * server is not advancing this player (AFK, hidden tab, backoff) so the
 * display holds instead of inventing progress the server may never grant.
 */
export const MAX_TICK_INTERPOLATION_MS = 60_000;

/** A server `gameTick` and the monotonic time at which the client received it. */
export interface TickAnchor {
  readonly tick: number;
  readonly receivedAtPerfMs: number;
}

/** A server UTC sample and the monotonic time it corresponds to. */
export interface ServerClockAnchor {
  readonly serverUtcMs: number;
  readonly perfMs: number;
}

/**
 * Server tick rate (ticks per real second) for a game speed. Matches
 * `computeTickSettlement` (speed × 1000 / tick_interval_ms with the
 * canonical 1 tick = 1 s). Returns 0 for a speed the server would reject
 * so the display never extrapolates at an unvalidated rate.
 */
export function displayTicksPerSecond(gameSpeed: number): number {
  if (!ALLOWED_DISPLAY_GAME_SPEEDS.includes(gameSpeed)) return 0;
  return gameSpeed * TICKS_PER_SECOND;
}

/**
 * Interpolated tick for display.
 *
 * Returns `serverTick` unchanged when there is no anchor for this exact
 * server tick yet (a new server value always wins immediately), when the
 * monotonic clock reading is missing / earlier than the anchor, or when
 * the rate is 0. Otherwise `serverTick + floor(elapsedSeconds × rate)`,
 * with elapsed time clamped to `MAX_TICK_INTERPOLATION_MS`.
 */
export function interpolateDisplayTick(input: {
  serverTick: number;
  anchor: TickAnchor | null;
  nowPerfMs: number | null;
  ticksPerSecond: number;
}): number {
  const { serverTick, anchor, nowPerfMs, ticksPerSecond } = input;
  if (!Number.isFinite(serverTick)) return 0;
  const base = Math.max(0, Math.floor(serverTick));
  if (
    anchor == null ||
    anchor.tick !== serverTick ||
    nowPerfMs == null ||
    !Number.isFinite(nowPerfMs) ||
    !Number.isFinite(anchor.receivedAtPerfMs) ||
    !Number.isFinite(ticksPerSecond) ||
    ticksPerSecond <= 0
  ) {
    return base;
  }
  const elapsedMs = Math.min(
    MAX_TICK_INTERPOLATION_MS,
    Math.max(0, nowPerfMs - anchor.receivedAtPerfMs),
  );
  return base + Math.floor((elapsedMs * ticksPerSecond) / 1000);
}

/**
 * Estimate the server's current UTC time from a server clock anchor and
 * the current monotonic time. `null` when no anchor / no reading.
 */
export function serverUtcNowMs(
  anchor: ServerClockAnchor | null,
  nowPerfMs: number | null,
): number | null {
  if (anchor == null || nowPerfMs == null || !Number.isFinite(nowPerfMs)) {
    return null;
  }
  const ms = anchor.serverUtcMs + (nowPerfMs - anchor.perfMs);
  return Number.isFinite(ms) ? ms : null;
}

/** Everything the header clock renders, derived from one frame. */
export interface HeaderClockReading {
  /** Player's interpolated game tick ("tick N"). */
  readonly displayTick: number;
  /** Shared server UTC ms for the world clock, or null before any sample. */
  readonly worldUtcMs: number | null;
}

/**
 * Pure header clock derivation. `worldUtcMs` depends ONLY on the server
 * clock anchor and the monotonic time — never on `gameTick` or
 * `gameSpeed` — so all players read the same world time at one instant.
 */
export function computeHeaderClock(input: {
  gameTick: number;
  gameSpeed: number;
  tickAnchor: TickAnchor | null;
  serverAnchor: ServerClockAnchor | null;
  nowPerfMs: number | null;
}): HeaderClockReading {
  return {
    displayTick: interpolateDisplayTick({
      serverTick: input.gameTick,
      anchor: input.tickAnchor,
      nowPerfMs: input.nowPerfMs,
      ticksPerSecond: displayTicksPerSecond(input.gameSpeed),
    }),
    worldUtcMs: serverUtcNowMs(input.serverAnchor, input.nowPerfMs),
  };
}

/**
 * Build a server clock anchor from one request/response round trip.
 *
 * `serverUtcMs` is when the server produced the timestamp; it is placed at
 * the midpoint of the request (`sentAtPerfMs`..`receivedAtPerfMs`) to
 * cancel symmetric network latency. `resolutionMs` (e.g. 1000 for an HTTP
 * `Date` header, which truncates to whole seconds) shifts the sample to
 * the middle of its resolution window. Returns null for invalid input.
 */
export function buildServerClockAnchor(input: {
  serverUtcMs: number;
  sentAtPerfMs: number;
  receivedAtPerfMs: number;
  resolutionMs?: number;
}): ServerClockAnchor | null {
  const { serverUtcMs, sentAtPerfMs, receivedAtPerfMs } = input;
  const resolutionMs = input.resolutionMs ?? 0;
  if (
    !Number.isFinite(serverUtcMs) ||
    !Number.isFinite(sentAtPerfMs) ||
    !Number.isFinite(receivedAtPerfMs) ||
    receivedAtPerfMs < sentAtPerfMs ||
    !Number.isFinite(resolutionMs) ||
    resolutionMs < 0
  ) {
    return null;
  }
  return {
    serverUtcMs: serverUtcMs + resolutionMs / 2,
    perfMs: (sentAtPerfMs + receivedAtPerfMs) / 2,
  };
}
