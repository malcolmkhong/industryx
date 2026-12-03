// @vitest-environment happy-dom
/**
 * SERVER_TIME_AUDIT D4 — useHeaderClock behaviour: the tick counter resets on
 * every server gameTick, advances at game speed, and the world clock follows
 * the server time sample (not the per-player tick).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { storeHolder } = vi.hoisted(() => ({
  storeHolder: {} as { store?: import("zustand").UseBoundStore<import("zustand").StoreApi<{ gameTick: number; gameSpeed: number }>> },
}));

vi.mock("@/lib/game/state/store", async () => {
  const { create } = await import("zustand");
  const store = create<{ gameTick: number; gameSpeed: number }>(() => ({
    gameTick: 0,
    gameSpeed: 1,
  }));
  storeHolder.store = store;
  return { useGameStore: store, formatNumber: (n: number) => String(n) };
});

import { useHeaderClock } from "@/lib/hooks/page/worldClock/useHeaderClock";
import {
  recordServerIsoSample,
  resetServerClockForTests,
} from "@/lib/hooks/page/worldClock/serverClockStore";
import { formatWorldClock } from "@/lib/utils/time";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let perfNow = 0;
let latest: ReturnType<typeof useHeaderClock> | null = null;
let root: Root | null = null;
let container: HTMLDivElement | null = null;

function Probe() {
  latest = useHeaderClock();
  return null;
}

function store() {
  if (!storeHolder.store) throw new Error("store mock not initialised");
  return storeHolder.store;
}

async function advance(ms: number) {
  perfNow += ms;
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

describe("useHeaderClock", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    perfNow = 1_000;
    vi.spyOn(performance, "now").mockImplementation(() => perfNow);
    resetServerClockForTests();
    store().setState({ gameTick: 100, gameSpeed: 1 });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(<Probe />);
    });
    await act(async () => {
      vi.advanceTimersByTime(0); // kickoff frame anchors the current tick
    });
  });

  afterEach(async () => {
    await act(async () => {
      root?.unmount();
    });
    container?.remove();
    latest = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("interpolates from the server tick and resets on each server update", async () => {
    expect(latest?.displayTick).toBe(100);
    await advance(3_000);
    expect(latest?.displayTick).toBe(103);

    // Server push arrives (e.g. live-tick settled 2 ticks less than the
    // client extrapolated): the counter resets to the server value.
    await act(async () => {
      store().setState({ gameTick: 101 });
    });
    expect(latest?.displayTick).toBe(101);
    await advance(2_000);
    expect(latest?.displayTick).toBe(103);
  });

  it("advances at the game speed", async () => {
    await act(async () => {
      store().setState({ gameSpeed: 5, gameTick: 200 });
    });
    await advance(2_000);
    expect(latest?.displayTick).toBe(210);
  });

  it("world clock comes from the server sample, not the player's tick", async () => {
    expect(latest?.worldUtcMs).toBeNull();
    expect(formatWorldClock(latest?.worldUtcMs ?? null)).toBe("--:--");

    await act(async () => {
      recordServerIsoSample("2026-07-15T10:00:00.000Z", perfNow, perfNow);
    });
    await advance(60_000);
    expect(latest?.worldUtcMs).toBe(Date.parse("2026-07-15T10:01:00.000Z"));
    expect(formatWorldClock(latest?.worldUtcMs ?? null)).toBe("10:01");

    // A wildly different gameTick does not move the world clock.
    await act(async () => {
      store().setState({ gameTick: 999_999 });
    });
    expect(latest?.worldUtcMs).toBe(Date.parse("2026-07-15T10:01:00.000Z"));
  });
});
