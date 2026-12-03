// Shared tick math (SERVER_TIME_AUDIT T1/A8): pure computeTickSettlement.
import { describe, expect, it } from "vitest";
import {
  computeTickSettlement,
  validateTickSettlementConfig,
} from "@/lib/game/production/engine/tick/elapsedTickSettlement";

const LIVE = validateTickSettlementConfig({
  tickIntervalMs: 1000,
  maxCatchUpTicks: 86_400,
  minOfflineMs: 60_000,
  maxTickRatePerSecond: 50,
});
const T0 = Date.parse("2026-07-09T00:00:00.000Z");

describe("computeTickSettlement", () => {
  it("floors to whole ticks and carries the remainder (1.9s at 1x)", () => {
    const s = computeTickSettlement(T0, T0 + 1900, 1, LIVE);
    expect(s.ticks).toBe(1);
    expect(s.nextCursorMs).toBe(T0 + 1000);
  });

  it("remainders never get lost across many small settlements", () => {
    let cursor = T0;
    let total = 0;
    for (let now = T0 + 700; now <= T0 + 70_000; now += 700) {
      const s = computeTickSettlement(cursor, now, 1, LIVE);
      total += s.ticks;
      cursor = s.nextCursorMs;
    }
    expect(total).toBe(70);
  });

  it("scales with speed using the consumed time ticks/speed", () => {
    const s = computeTickSettlement(T0, T0 + 1_050, 10, LIVE);
    expect(s.ticks).toBe(10);
    expect(s.nextCursorMs).toBe(T0 + 1_000);
  });

  it("honours tick_interval_ms (2000ms → 10 ticks in 20s)", () => {
    const cfg = { ...LIVE, tickIntervalMs: 2000 };
    expect(computeTickSettlement(T0, T0 + 20_000, 1, cfg).ticks).toBe(10);
  });

  it("negative elapsed → 0 ticks, cursor unchanged", () => {
    const s = computeTickSettlement(T0, T0 - 5_000, 1, LIVE);
    expect(s).toMatchObject({ ticks: 0, elapsedMs: 0, nextCursorMs: T0 });
  });

  it("catch-up cap forfeits the excess and moves the cursor to now", () => {
    const now = T0 + 100_000_000;
    const s = computeTickSettlement(T0, now, 1, LIVE);
    expect(s.ticks).toBe(86_400);
    expect(s.cappedByCatchUp).toBe(true);
    expect(s.nextCursorMs).toBe(now);
    expect(s.forfeitedMs).toBe(100_000_000 - 86_400_000);
  });

  it("maxTickRatePerSecond is a per-second rate limit, never an absolute cap at live config", () => {
    // 10x for 1h = 36000 ticks; rate 10/s < 50/s so it does not bind.
    const s = computeTickSettlement(T0, T0 + 3_600_000, 10, LIVE);
    expect(s.ticks).toBe(36_000);
    expect(s.cappedByRate).toBe(false);
    const limited = computeTickSettlement(T0, T0 + 10_000, 10, { ...LIVE, maxTickRatePerSecond: 4 });
    expect(limited.ticks).toBe(40);
    expect(limited.cappedByRate).toBe(true);
  });

  it("rejects invalid speed / timestamps / config (fail-closed)", () => {
    expect(() => computeTickSettlement(T0, T0 + 1000, 3, LIVE)).toThrow(RangeError);
    expect(() => computeTickSettlement(Number.NaN, T0, 1, LIVE)).toThrow(RangeError);
    expect(() =>
      validateTickSettlementConfig({
        tickIntervalMs: 0,
        maxCatchUpTicks: 1,
        minOfflineMs: 0,
        maxTickRatePerSecond: 50,
      }),
    ).toThrow(RangeError);
  });
});
