/**
 * time-audit (area D — timezone / day boundary / world clock).
 *
 *  - Daily reward "day" = UTC date sliced from Postgres now_iso() (good,
 *    host-TZ independent) — controls below pin that.
 *  - D2: a malformed now_iso payload is sliced into a bogus claimDate and
 *        stamped into loginStreak.lastLoginDate instead of failing closed.
 *  - D3 (fixed): world clock helpers rejected NaN / zero tick rates only
 *        partially; now RangeError for any non-finite or ≤ 0 rate/input.
 *  - D4 (fixed): formatWorldClock used to map a PER-PLAYER gameTick onto
 *        a fixed 2026-01-01 epoch (GMT+8), so two players at the same
 *        instant saw different "world" times. It now renders server UTC.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let nowIso: unknown = "2026-07-15T00:00:00.500Z";
vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({ rpc: async () => ({ data: nowIso, error: null }) }),
}));
vi.mock("@/lib/game/config/configCache", () => ({
  getStreakMultiplier: () => 1,
  WEEKLY_DAILY_REWARDS: [{ day: 1, type: "money", amount: 100, resource: null }],
}));
vi.mock("@/lib/db/game/dailyRewards", () => ({
  recordDailyRewardClaim: vi.fn(async () => undefined),
  upsertUserStreakFromClaim: vi.fn(async () => undefined),
}));

import { handleClaimDailyRewardAction } from "@/lib/game/actions/server/handlers/rewards";
import {
  DEFAULT_WORLD_CLOCK,
  formatWorldClock,
  tickToUtcMs,
  utcMsToTick,
  WORLD_CLOCK_DISPLAY_UTC_OFFSET_HOURS,
} from "@/lib/utils/time";
import { computeHeaderClock } from "@/lib/hooks/page/worldClock/headerClockMath";

const gameState = {
  money: 0,
  totalMoneyEarned: 0,
  loginStreak: {
    currentStreak: 0,
    longestStreak: 0,
    lastLoginDate: "",
    totalLogins: 0,
    weeklyRewards: [{ day: 1, type: "money", amount: 100, claimed: false }],
  },
} as never;

describe("time-audit D: daily reward day boundary", () => {
  beforeEach(() => {
    nowIso = "2026-07-15T00:00:00.500Z";
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("control: claimDate is the DB UTC date even when the host clock is on the previous day", async () => {
    vi.setSystemTime(new Date("2026-07-14T20:00:00.000Z")); // host 4h behind
    const res = await handleClaimDailyRewardAction({ day: 1 }, gameState, "u1");
    expect(res.valid).toBe(true);
    const ls = (res.correctedState as { loginStreak: { lastLoginDate: string } }).loginStreak;
    expect(ls.lastLoginDate).toBe("2026-07-15");
  });

  it("control: refuses to claim when the DB clock is unavailable", async () => {
    nowIso = null;
    const res = await handleClaimDailyRewardAction({ day: 1 }, gameState, "u1");
    expect(res.valid).toBe(false);
  });

  // FIXED D2 (T8): getServerNowISO rejects non-ISO payloads; the claim
  // fails closed with a 503 instead of stamping a bogus lastLoginDate.
  it("D2: a malformed now_iso payload is refused instead of becoming lastLoginDate", async () => {
    nowIso = "<html>502 Bad Gateway";
    const res = await handleClaimDailyRewardAction({ day: 1 }, gameState, "u1");
    expect(res.valid).toBe(false);
    expect(res.code).toBe("SERVER_TIME_UNAVAILABLE");
    expect(res.httpStatus).toBe(503);
  });
});

describe("time-audit D: world clock", () => {
  it("control: formatWorldClock is host-TZ independent (pure UTC math + explicit offset constant)", () => {
    // D4 decision: the world clock is UTC (offset constant = 0) so its
    // midnight matches the UTC daily-reset day key.
    expect(WORLD_CLOCK_DISPLAY_UTC_OFFSET_HOURS).toBe(0);
    expect(DEFAULT_WORLD_CLOCK.displayTimezoneOffsetHours).toBe(0);
    expect(formatWorldClock(Date.parse("2026-07-15T23:59:59.999Z"))).toBe("23:59");
    expect(formatWorldClock(Date.parse("2026-07-16T00:00:00.000Z"))).toBe("00:00");
    // Offset is applied from the descriptor, not the host TZ.
    expect(
      formatWorldClock(Date.parse("2026-07-15T16:30:00.000Z"), {
        ...DEFAULT_WORLD_CLOCK,
        displayTimezoneOffsetHours: 8,
      }),
    ).toBe("00:30");
    expect(formatWorldClock(null)).toBe("--:--");
    expect(formatWorldClock(Number.NaN)).toBe("--:--");
  });

  it("control: utcMsToTick / tickToUtcMs round-trip at 1 tick/s", () => {
    const ms = DEFAULT_WORLD_CLOCK.epochMs + 12_345_000;
    expect(tickToUtcMs(utcMsToTick(ms, DEFAULT_WORLD_CLOCK), DEFAULT_WORLD_CLOCK)).toBe(ms);
  });

  // FIXED D3: rate must be finite and > 0 (RangeError).
  it("D3: utcMsToTick rejects a NaN tick rate", () => {
    expect(() => utcMsToTick(Date.now(), { epochMs: 0, ticksPerSecond: Number.NaN })).toThrow(RangeError);
    expect(() => utcMsToTick(Date.now(), { epochMs: 0, ticksPerSecond: Number.POSITIVE_INFINITY })).toThrow(RangeError);
    expect(() => utcMsToTick(Number.NaN, DEFAULT_WORLD_CLOCK)).toThrow(RangeError);
  });

  // FIXED D3
  it("D3: tickToUtcMs returns a finite epoch or throws for a zero tick rate", () => {
    let v: number | undefined;
    try {
      v = tickToUtcMs(10, { epochMs: 0, ticksPerSecond: 0 });
    } catch (err) {
      expect(err).toBeInstanceOf(RangeError);
      expect(() => tickToUtcMs(10, { epochMs: 0, ticksPerSecond: -1 })).toThrow(RangeError);
      expect(() => tickToUtcMs(Number.NaN, DEFAULT_WORLD_CLOCK)).toThrow(RangeError);
      expect(() => tickToUtcMs(10, { epochMs: Number.NaN })).toThrow(RangeError);
      return;
    }
    expect(Number.isFinite(v)).toBe(true);
  });

  // FIXED D4: the world clock is server UTC (shared), the per-player tick
  // only drives "tick N". Same server instant → same world time.
  it("D4: two players at the same real instant see the same world clock", () => {
    const serverAnchor = { serverUtcMs: Date.parse("2026-07-15T10:00:00.000Z"), perfMs: 0 };
    const veteranTick = 500_000; // old account
    const newcomerTick = 30; // account created 30s ago
    const veteran = computeHeaderClock({
      gameTick: veteranTick,
      gameSpeed: 10,
      tickAnchor: { tick: veteranTick, receivedAtPerfMs: 0 },
      serverAnchor,
      nowPerfMs: 5_000,
    });
    const newcomer = computeHeaderClock({
      gameTick: newcomerTick,
      gameSpeed: 1,
      tickAnchor: { tick: newcomerTick, receivedAtPerfMs: 0 },
      serverAnchor,
      nowPerfMs: 5_000,
    });
    expect(formatWorldClock(veteran.worldUtcMs)).toBe(formatWorldClock(newcomer.worldUtcMs));
    expect(formatWorldClock(veteran.worldUtcMs)).toBe("10:00");
  });
});
