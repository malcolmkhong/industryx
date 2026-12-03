// @vitest-environment happy-dom
/**
 * Time audit — areas 6/7/10, findings S2, S4, S5.
 *
 * Behavioral (rendered) test of useLiveServerTick gating. The hook gates
 * every poll on the client wall clock (`Date.now() - lastSyncAt`) and on
 * `lastSyncAt` being non-null. These tests mount the real hook with mocked
 * collaborators and fake timers and count POSTs to /api/game/state/live-tick.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ lastSyncAt: null as number | null, hydrated: true }));

vi.mock("@/components/providers/AuthProvider", () => ({
  useAuth: () => ({ user: { id: "user-1" }, deviceId: "device-1" }),
}));
vi.mock("@/lib/auth/orchestrator/registry", () => ({
  getOrchestratorStateSnapshot: () => ({ userId: null, deviceId: null }),
}));
vi.mock("@/lib/auth/orchestrator/storage", () => ({
  createDeviceIdStorage: () => ({ get: () => null }),
}));
vi.mock("@/lib/game/state/store", () => ({
  applyServerState: vi.fn(),
  useGameStore: (selector: (s: { hydrated: boolean }) => unknown) =>
    selector({ hydrated: h.hydrated }),
}));
vi.mock("@/lib/hooks/useCloudSync", () => ({
  useCloudSync: () => ({ lastSyncAt: h.lastSyncAt }),
}));

import { useLiveServerTick } from "@/lib/hooks/page/useLiveServerTick";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Harness(): null {
  useLiveServerTick();
  return null;
}

const T0 = new Date("2026-12-01T12:00:00.000Z").getTime();
let root: Root | null = null;
let container: HTMLElement | null = null;
let fetchMock: ReturnType<typeof vi.fn>;

function liveTickCalls(): number {
  return fetchMock.mock.calls.filter((c) =>
    String(c[0]).includes("/api/game/state/live-tick"),
  ).length;
}

async function mount(): Promise<void> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(createElement(Harness));
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(T0);
  h.hydrated = true;
  fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ ticksApplied: 1, newState: { gameTick: 1 } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = null;
  container?.remove();
  container = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("time-audit — useLiveServerTick gating (rendered)", () => {
  it("control: polls when the last cloud sync was 30s ago", async () => {
    h.lastSyncAt = T0 - 30_000;
    await mount();
    await advance(25_000);
    expect(liveTickCalls()).toBeGreaterThan(0);
  });

  // FIXED (T2): gated on store hydration, not on the cloud-save marker.
  it("polls after bootstrap even before the first cloud save (lastSyncAt null)", async () => {
    h.lastSyncAt = null;
    await mount();
    await advance(120_000);
    expect(liveTickCalls()).toBeGreaterThan(0);
  });

  // FIXED (T12): AFK is measured from user input, not from the last save.
  it("keeps polling a visible tab whose last save is 6 minutes old", async () => {
    h.lastSyncAt = T0 - 6 * 60_000;
    await mount();
    await advance(60_000);
    expect(liveTickCalls()).toBeGreaterThan(0);
  });

  // FIXED (T12): gating uses a monotonic clock; wall-clock jumps do not matter.
  it("keeps polling after the client clock jumps back 1 hour", async () => {
    h.lastSyncAt = T0 - 30_000;
    vi.setSystemTime(T0 - 60 * 60_000);
    await mount();
    await advance(60_000);
    expect(liveTickCalls()).toBeGreaterThan(0);
  });

  // FIXED (T12): see above.
  it("keeps polling after the client clock jumps forward 10 minutes", async () => {
    h.lastSyncAt = T0 - 30_000;
    vi.setSystemTime(T0 + 10 * 60_000);
    await mount();
    await advance(60_000);
    expect(liveTickCalls()).toBeGreaterThan(0);
  });

  it("does not poll before the store is hydrated by bootstrap", async () => {
    h.hydrated = false;
    await mount();
    await advance(120_000);
    expect(liveTickCalls()).toBe(0);
  });

  it("pauses after 5 minutes without user input and resumes on input", async () => {
    let mono = 1_000;
    const spy = vi.spyOn(performance, "now").mockImplementation(() => mono);
    await mount();
    mono += 6 * 60_000; // AFK: no input for 6 minutes (monotonic clock)
    await advance(30_000);
    expect(liveTickCalls()).toBe(0);
    window.dispatchEvent(new Event("keydown"));
    await advance(15_000);
    expect(liveTickCalls()).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("documents: no poll is made while the tab is hidden", async () => {
    h.lastSyncAt = T0 - 30_000;
    const spy = vi
      .spyOn(document, "visibilityState", "get")
      .mockReturnValue("hidden");
    await mount();
    await advance(60_000);
    expect(liveTickCalls()).toBe(0);
    spy.mockRestore();
  });
});
