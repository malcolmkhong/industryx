// ============================================
// elapsedTickSettlement — shared server tick math.
//
// SINGLE source of truth for converting wall-clock time between the
// persisted tick cursor (`server_game_state.last_tick_at`) and the
// authoritative DB clock (`now_iso()`) into game ticks. Used by:
//   - action / live-tick settlement (`applyElapsedTicks`)
//   - offline-progress settlement (`/api/game/state/offline-progress`)
// so both paths produce identical tick counts for the same interval
// (SERVER_TIME_AUDIT T1 / T10 / A8).
//
// Semantics (all inputs validated, fail-closed RangeError):
//
//   elapsedMs      = max(0, nowMs - cursorMs)        (negative → 0, cursor kept)
//   speedTicksPerMs = gameSpeed / tickIntervalMs
//   rateTicksPerMs  = maxTickRatePerSecond / 1000
//   ticksPerMs      = min(speedTicksPerMs, rateTicksPerMs)
//   rawTicks        = floor(elapsedMs * ticksPerMs)
//   ticks           = min(rawTicks, maxCatchUpTicks)
//
//   - `maxTickRatePerSecond` is a RATE limit (ticks per real elapsed
//     second), not an absolute per-request cap. With tick_interval_ms=1000
//     and speed ≤ 10 the effective rate is ≤ 10 ticks/s, so the live
//     value (50) never binds; it only protects against a misconfigured
//     (tiny) tick interval producing a runaway tick rate. When it binds,
//     elapsed time is converted at the limited rate (the excess SPEED is
//     dropped, the time itself is fully consumed), so nothing accumulates.
//   - `maxCatchUpTicks` (`game_config_game.max_offline_ticks`) is the
//     absolute per-settlement catch-up cap = the offline-earnings cap.
//     Time beyond the cap is forfeited (cursor → now), otherwise repeated
//     requests would replay an unbounded absence in cap-sized chunks.
//   - Otherwise the cursor advances ONLY by the time actually converted
//     into ticks (`ticks / ticksPerMs`, rounded UP to whole ms so a
//     remainder can never be credited twice), never past `now`. The
//     fractional remainder carries over to the next settlement.
// ============================================

export interface TickSettlementConfig {
  /** game_config_game.tick_interval_ms — real ms per tick at 1x. */
  tickIntervalMs: number;
  /** game_config_game.max_offline_ticks — absolute catch-up cap per settlement. */
  maxCatchUpTicks: number;
  /** game_config_game.min_offline_ms — gap that counts as an "offline" absence. */
  minOfflineMs: number;
  /** game_config_balance.limits.maxTickRatePerSecond — ticks per real second. */
  maxTickRatePerSecond: number;
}

export interface TickSettlement {
  /** Ticks to run (safe non-negative integer). */
  ticks: number;
  /** Real time between cursor and now (0 when the clock went backwards). */
  elapsedMs: number;
  /** Real time converted into `ticks`. */
  consumedMs: number;
  /** Real time discarded by the catch-up cap or the rate limit. */
  forfeitedMs: number;
  /** New cursor value in epoch ms (cursorMs ≤ nextCursorMs ≤ nowMs). */
  nextCursorMs: number;
  /** True when `maxCatchUpTicks` truncated the settlement. */
  cappedByCatchUp: boolean;
  /** True when `maxTickRatePerSecond` limited the tick rate. */
  cappedByRate: boolean;
}

const ALLOWED_GAME_SPEEDS: readonly number[] = [1, 2, 5, 10];

function requireIntegerInRange(
  name: string,
  value: unknown,
  min: number,
  max: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new RangeError(
      `[elapsedTickSettlement] ${name} invalid: ${String(value)} (expected integer ${min}..${max})`,
    );
  }
  return value;
}

/**
 * Validate the settlement tunables. Ranges mirror the offline route's
 * historical validation of `game_config_game` and the balance validator
 * range for `maxTickRatePerSecond` (1..1000). Throws RangeError.
 */
export function validateTickSettlementConfig(input: {
  tickIntervalMs: unknown;
  maxCatchUpTicks: unknown;
  minOfflineMs: unknown;
  maxTickRatePerSecond: unknown;
}): TickSettlementConfig {
  return {
    tickIntervalMs: requireIntegerInRange("tick_interval_ms", input.tickIntervalMs, 1, 60_000),
    maxCatchUpTicks: requireIntegerInRange("max_offline_ticks", input.maxCatchUpTicks, 1, 604_800),
    minOfflineMs: requireIntegerInRange("min_offline_ms", input.minOfflineMs, 0, 3_600_000),
    maxTickRatePerSecond: requireIntegerInRange(
      "maxTickRatePerSecond",
      input.maxTickRatePerSecond,
      1,
      1_000,
    ),
  };
}

/**
 * Read the settlement tunables from a raw `game_config_game` row
 * (snake_case, as returned by `fetchGameConfigFromSupabase().gameConfig`).
 * Missing keys fail closed.
 */
export function tickSettlementConfigFromGameConfigRow(
  row: Record<string, unknown>,
  maxTickRatePerSecond: unknown,
): TickSettlementConfig {
  return validateTickSettlementConfig({
    tickIntervalMs: row.tick_interval_ms,
    maxCatchUpTicks: row.max_offline_ticks,
    minOfflineMs: row.min_offline_ms,
    maxTickRatePerSecond,
  });
}

/** Parse an ISO timestamp to epoch ms; throws RangeError on garbage. */
export function parseCursorTimestamp(name: string, iso: string): number {
  const ms = new Date(iso).getTime();
  if (!Number.isFinite(ms)) {
    throw new RangeError(`[elapsedTickSettlement] Invalid timestamp format: ${name}=${iso}`);
  }
  return ms;
}

/**
 * Pure tick math. See module header for semantics.
 */
export function computeTickSettlement(
  cursorMs: number,
  nowMs: number,
  gameSpeed: number,
  config: TickSettlementConfig,
): TickSettlement {
  if (!Number.isFinite(cursorMs) || !Number.isFinite(nowMs)) {
    throw new RangeError(
      `[elapsedTickSettlement] Invalid timestamp: cursor=${cursorMs}, now=${nowMs}`,
    );
  }
  if (!ALLOWED_GAME_SPEEDS.includes(gameSpeed)) {
    throw new RangeError(`[elapsedTickSettlement] Invalid game speed: ${gameSpeed}`);
  }

  const elapsedMs = Math.max(0, nowMs - cursorMs);
  if (elapsedMs === 0) {
    return {
      ticks: 0,
      elapsedMs: 0,
      consumedMs: 0,
      forfeitedMs: 0,
      nextCursorMs: cursorMs,
      cappedByCatchUp: false,
      cappedByRate: false,
    };
  }

  // Work in "ticks per second" (exact for integer configs) to avoid
  // float drift: ticks = floor(elapsedMs * rate / 1000).
  const speedTicksPerSecond = (gameSpeed * 1000) / config.tickIntervalMs;
  const cappedByRate = speedTicksPerSecond > config.maxTickRatePerSecond;
  const ticksPerSecond = cappedByRate
    ? config.maxTickRatePerSecond
    : speedTicksPerSecond;

  const rawTicks = Math.floor((elapsedMs * ticksPerSecond) / 1000 + 1e-9);

  if (rawTicks > config.maxCatchUpTicks) {
    const ticks = config.maxCatchUpTicks;
    const consumedMs = Math.min(elapsedMs, Math.ceil((ticks * 1000) / ticksPerSecond - 1e-9));
    return {
      ticks,
      elapsedMs,
      consumedMs,
      forfeitedMs: elapsedMs - consumedMs,
      nextCursorMs: nowMs,
      cappedByCatchUp: true,
      cappedByRate,
    };
  }

  const ticks = rawTicks;
  const consumedMs = Math.min(elapsedMs, Math.ceil((ticks * 1000) / ticksPerSecond - 1e-9));
  return {
    ticks,
    elapsedMs,
    consumedMs,
    forfeitedMs: 0,
    nextCursorMs: cursorMs + consumedMs,
    cappedByCatchUp: false,
    cappedByRate,
  };
}
