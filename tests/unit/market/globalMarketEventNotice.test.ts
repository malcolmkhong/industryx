// Client side of the global market event notice (GET /api/market/state
// `activeGlobalEvent`) and the market-poll clock sample that keeps the
// header world clock alive for guests in non-leader tabs.

import { afterEach, describe, expect, it } from "vitest";

import {
  getActiveGlobalMarketEvent,
  globalMarketEventRemainingSeconds,
  globalMarketEventToChipEvent,
  parseClientGlobalMarketEvent,
  resetActiveGlobalMarketEventForTests,
  setActiveGlobalMarketEvent,
  subscribeActiveGlobalMarketEvent,
} from "@/lib/game/market/globalEvents/clientGlobalMarketEvent";
import { recordMarketStateClockSample } from "@/lib/hooks/useServerMarket";
import {
  getServerClockAnchor,
  resetServerClockForTests,
} from "@/lib/hooks/page/worldClock/serverClockStore";

const WIRE_EVENT = {
  templateId: "economicBoom",
  name: "Economic Boom",
  description: "All prices up",
  icon: "game-icons:profit",
  effects: [{ id: "economicBoom-effect-0", type: "marketPriceMultiplier", target: "all", value: 1.5 }],
  startedAt: "2026-12-03T00:00:00.000Z",
  expiresAt: "2026-12-03T00:30:00.000Z",
  remainingMs: 90_500,
};

function headers(date: string | null) {
  return { headers: { get: (name: string) => (name.toLowerCase() === "date" ? date : null) } };
}

afterEach(() => {
  resetActiveGlobalMarketEventForTests();
  resetServerClockForTests();
});

describe("parseClientGlobalMarketEvent", () => {
  it("parses the wire event and anchors it at receipt time", () => {
    const e = parseClientGlobalMarketEvent(WIRE_EVENT, 1_000);
    expect(e).toMatchObject({ templateId: "economicBoom", remainingMs: 90_500, receivedAtPerfMs: 1_000 });
    expect(e?.effects).toHaveLength(1);
  });

  it("null / missing / malformed / already-ended events yield no notice", () => {
    expect(parseClientGlobalMarketEvent(null, 0)).toBeNull();
    expect(parseClientGlobalMarketEvent(undefined, 0)).toBeNull();
    expect(parseClientGlobalMarketEvent({ ...WIRE_EVENT, name: 3 }, 0)).toBeNull();
    expect(parseClientGlobalMarketEvent({ ...WIRE_EVENT, remainingMs: 0 }, 0)).toBeNull();
    expect(
      parseClientGlobalMarketEvent({ ...WIRE_EVENT, effects: [{ id: "x", type: "bogus", target: "all", value: 2 }] }, 0),
    ).toBeNull();
  });
});

describe("countdown on the monotonic clock", () => {
  it("counts down from the server remaining time, never below zero", () => {
    const e = parseClientGlobalMarketEvent(WIRE_EVENT, 1_000)!;
    expect(globalMarketEventRemainingSeconds(e, 1_000)).toBe(91);
    expect(globalMarketEventRemainingSeconds(e, 31_000)).toBe(61);
    expect(globalMarketEventRemainingSeconds(e, 500_000)).toBe(0);
    // A perf clock earlier than receipt never adds time.
    expect(globalMarketEventRemainingSeconds(e, 0)).toBe(91);
  });

  it("maps to the ActiveEventChip GameEvent shape", () => {
    const e = parseClientGlobalMarketEvent(WIRE_EVENT, 0)!;
    const chip = globalMarketEventToChipEvent(e, 61);
    expect(chip).toMatchObject({ name: "Economic Boom", remaining: 61, icon: "game-icons:profit" });
    expect(chip.effects[0]).toMatchObject({ type: "marketPriceMultiplier", target: "all", value: 1.5 });
  });
});

describe("display store", () => {
  it("notifies subscribers when the event starts, refreshes and ends", () => {
    let calls = 0;
    subscribeActiveGlobalMarketEvent(() => {
      calls += 1;
    });
    setActiveGlobalMarketEvent(null);
    expect(calls).toBe(0);
    setActiveGlobalMarketEvent(parseClientGlobalMarketEvent(WIRE_EVENT, 0));
    expect(getActiveGlobalMarketEvent()?.name).toBe("Economic Boom");
    setActiveGlobalMarketEvent(parseClientGlobalMarketEvent({ ...WIRE_EVENT, remainingMs: 80_000 }, 10_000));
    expect(getActiveGlobalMarketEvent()?.remainingMs).toBe(80_000);
    setActiveGlobalMarketEvent(null);
    expect(getActiveGlobalMarketEvent()).toBeNull();
    expect(calls).toBe(3);
  });
});

describe("recordMarketStateClockSample (header clock without heartbeat)", () => {
  it("uses the HTTP Date header when the body carries no serverTime", () => {
    recordMarketStateClockSample({}, headers("Thu, 03 Dec 2026 00:15:00 GMT"), 100, 120);
    expect(getServerClockAnchor()?.serverUtcMs).toBeGreaterThanOrEqual(Date.parse("2026-12-03T00:15:00Z"));
  });

  it("prefers the millisecond DB-clock serverTime from the body", () => {
    recordMarketStateClockSample(
      { serverTime: "2026-12-03T00:15:00.250Z" },
      headers("Thu, 03 Dec 2026 00:20:00 GMT"),
      100,
      100,
    );
    expect(getServerClockAnchor()?.serverUtcMs).toBe(Date.parse("2026-12-03T00:15:00.250Z"));
  });

  it("ignores a missing Date header (keeps no anchor)", () => {
    recordMarketStateClockSample({}, headers(null), 100, 120);
    expect(getServerClockAnchor()).toBeNull();
  });
});
