/**
 * SERVER_TIME_AUDIT D4 — pure header clock math + server clock sampling.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_TICK_INTERPOLATION_MS,
  buildServerClockAnchor,
  computeHeaderClock,
  displayTicksPerSecond,
  interpolateDisplayTick,
  serverUtcNowMs,
} from "@/lib/hooks/page/worldClock/headerClockMath";
import {
  getServerClockAnchor,
  parseServerIsoMs,
  recordServerDateHeaderSample,
  recordServerIsoSample,
  resetServerClockForTests,
} from "@/lib/hooks/page/worldClock/serverClockStore";

describe("displayTicksPerSecond", () => {
  it("matches the server rate (speed × 1 tick/s) for allowed speeds", () => {
    expect(displayTicksPerSecond(1)).toBe(1);
    expect(displayTicksPerSecond(2)).toBe(2);
    expect(displayTicksPerSecond(5)).toBe(5);
    expect(displayTicksPerSecond(10)).toBe(10);
  });

  it("returns 0 (no extrapolation) for speeds the server rejects", () => {
    for (const s of [0, 3, 2.5, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(displayTicksPerSecond(s)).toBe(0);
    }
  });
});

describe("interpolateDisplayTick", () => {
  const anchor = { tick: 100, receivedAtPerfMs: 5_000 };

  it("advances from the last server tick by real elapsed time × speed", () => {
    expect(
      interpolateDisplayTick({ serverTick: 100, anchor, nowPerfMs: 8_500, ticksPerSecond: 1 }),
    ).toBe(103);
    expect(
      interpolateDisplayTick({ serverTick: 100, anchor, nowPerfMs: 8_500, ticksPerSecond: 5 }),
    ).toBe(117);
  });

  it("resets to the new server tick as soon as it differs from the anchor", () => {
    // 9 s after the old anchor the server pushes 107: show 107, not 116.
    expect(
      interpolateDisplayTick({ serverTick: 107, anchor, nowPerfMs: 14_000, ticksPerSecond: 1 }),
    ).toBe(107);
  });

  it("caps extrapolation at MAX_TICK_INTERPOLATION_MS", () => {
    expect(
      interpolateDisplayTick({
        serverTick: 100,
        anchor,
        nowPerfMs: 5_000 + MAX_TICK_INTERPOLATION_MS * 10,
        ticksPerSecond: 2,
      }),
    ).toBe(100 + (MAX_TICK_INTERPOLATION_MS / 1000) * 2);
  });

  it("never goes below the server tick (monotonic clock earlier than anchor)", () => {
    expect(
      interpolateDisplayTick({ serverTick: 100, anchor, nowPerfMs: 1_000, ticksPerSecond: 1 }),
    ).toBe(100);
  });

  it("shows the raw server tick without an anchor, a reading, or a rate", () => {
    expect(interpolateDisplayTick({ serverTick: 100, anchor: null, nowPerfMs: 9_000, ticksPerSecond: 1 })).toBe(100);
    expect(interpolateDisplayTick({ serverTick: 100, anchor, nowPerfMs: null, ticksPerSecond: 1 })).toBe(100);
    expect(interpolateDisplayTick({ serverTick: 100, anchor, nowPerfMs: 9_000, ticksPerSecond: 0 })).toBe(100);
    expect(interpolateDisplayTick({ serverTick: 100, anchor, nowPerfMs: 9_000, ticksPerSecond: Number.NaN })).toBe(100);
  });

  it("returns 0 for a non-finite server tick", () => {
    expect(interpolateDisplayTick({ serverTick: Number.NaN, anchor: null, nowPerfMs: null, ticksPerSecond: 1 })).toBe(0);
  });
});

describe("serverUtcNowMs / buildServerClockAnchor", () => {
  it("places the server timestamp at the request midpoint", () => {
    const a = buildServerClockAnchor({
      serverUtcMs: 1_000_000,
      sentAtPerfMs: 100,
      receivedAtPerfMs: 300,
    });
    expect(a).toEqual({ serverUtcMs: 1_000_000, perfMs: 200 });
    expect(serverUtcNowMs(a, 1_200)).toBe(1_001_000);
  });

  it("centres a whole-second (Date header) sample", () => {
    const a = buildServerClockAnchor({
      serverUtcMs: 1_000_000,
      sentAtPerfMs: 0,
      receivedAtPerfMs: 0,
      resolutionMs: 1000,
    });
    expect(a?.serverUtcMs).toBe(1_000_500);
  });

  it("rejects invalid samples", () => {
    expect(buildServerClockAnchor({ serverUtcMs: Number.NaN, sentAtPerfMs: 0, receivedAtPerfMs: 1 })).toBeNull();
    expect(buildServerClockAnchor({ serverUtcMs: 1, sentAtPerfMs: 5, receivedAtPerfMs: 1 })).toBeNull();
    expect(serverUtcNowMs(null, 5)).toBeNull();
    expect(serverUtcNowMs({ serverUtcMs: 1, perfMs: 0 }, null)).toBeNull();
  });
});

describe("computeHeaderClock — shared world clock (D4)", () => {
  const serverAnchor = { serverUtcMs: Date.parse("2026-07-15T10:00:00.000Z"), perfMs: 0 };

  it("two players with different gameTicks/speeds read the same world time", () => {
    const veteran = computeHeaderClock({
      gameTick: 500_000,
      gameSpeed: 10,
      tickAnchor: { tick: 500_000, receivedAtPerfMs: 0 },
      serverAnchor,
      nowPerfMs: 90_000,
    });
    const newcomer = computeHeaderClock({
      gameTick: 30,
      gameSpeed: 1,
      tickAnchor: { tick: 30, receivedAtPerfMs: 0 },
      serverAnchor,
      nowPerfMs: 90_000,
    });
    expect(veteran.worldUtcMs).toBe(Date.parse("2026-07-15T10:01:30.000Z"));
    expect(newcomer.worldUtcMs).toBe(veteran.worldUtcMs);
    expect(veteran.displayTick).not.toBe(newcomer.displayTick);
  });

  it("world time is unknown (null) before any server sample", () => {
    expect(
      computeHeaderClock({
        gameTick: 1,
        gameSpeed: 1,
        tickAnchor: null,
        serverAnchor: null,
        nowPerfMs: 10,
      }).worldUtcMs,
    ).toBeNull();
  });
});

describe("serverClockStore", () => {
  beforeEach(() => resetServerClockForTests());

  it("parses Z and ±HH:MM server timestamps, rejects garbage", () => {
    expect(parseServerIsoMs("2026-07-15T10:00:00.123Z")).toBe(Date.parse("2026-07-15T10:00:00.123Z"));
    expect(parseServerIsoMs("2026-07-15T12:00:00+02:00")).toBe(Date.parse("2026-07-15T10:00:00Z"));
    expect(parseServerIsoMs("<html>502")).toBeNull();
    expect(parseServerIsoMs("2026-07-15 10:00:00")).toBeNull();
    expect(parseServerIsoMs(undefined)).toBeNull();
  });

  it("records a body sample and ignores a malformed one", () => {
    expect(recordServerIsoSample("2026-07-15T10:00:00.000Z", 0, 100)).toBe(true);
    const a = getServerClockAnchor();
    expect(a).toEqual({ serverUtcMs: Date.parse("2026-07-15T10:00:00.000Z"), perfMs: 50 });
    expect(recordServerIsoSample("nope", 0, 100)).toBe(false);
    expect(getServerClockAnchor()).toBe(a);
  });

  it("uses a Date header only when no ms-precision body sample exists", () => {
    expect(recordServerDateHeaderSample("Wed, 15 Jul 2026 10:00:00 GMT", 0, 0)).toBe(true);
    expect(getServerClockAnchor()?.serverUtcMs).toBe(Date.parse("2026-07-15T10:00:00.500Z"));
    expect(recordServerIsoSample("2026-07-15T10:00:05.000Z", 0, 0)).toBe(true);
    expect(recordServerDateHeaderSample("Wed, 15 Jul 2026 10:00:09 GMT", 0, 0)).toBe(false);
    expect(getServerClockAnchor()?.serverUtcMs).toBe(Date.parse("2026-07-15T10:00:05.000Z"));
    expect(recordServerDateHeaderSample(null, 0, 0)).toBe(false);
    expect(recordServerDateHeaderSample("garbage", 0, 0)).toBe(false);
  });
});
