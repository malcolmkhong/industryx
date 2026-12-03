// @vitest-environment happy-dom
/**
 * Time audit T2 / T10: useOfflineProgressCheck.
 *   - starts once the store is hydrated (bootstrap), not on lastSyncAt;
 *   - the request is not aborted when unrelated state changes mid-flight
 *     (the server has already persisted the settlement);
 *   - dropped only on unmount or user change;
 *   - runs once per user per session;
 *   - dialog comes from the server `offlineSummary`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  user: { id: "user-1" } as { id: string } | null,
  hydrated: true,
  applyServerState: vi.fn(() => true),
}));

vi.mock("@/components/providers/AuthProvider", () => ({
  useAuth: () => ({ user: h.user }),
}));
vi.mock("@/lib/game/state/store", () => {
  const useGameStore = (selector: (s: { hydrated: boolean }) => unknown) =>
    selector({ hydrated: h.hydrated });
  useGameStore.getState = () => ({ money: 100, resources: { iron: 5 } });
  return { useGameStore, applyServerState: h.applyServerState };
});

import {
  useOfflineProgressCheck,
  type OfflineProgressData,
} from "@/lib/hooks/page/useOfflineProgressCheck";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let latest: { offlineData: OfflineProgressData | null; offlineDialogOpen: boolean } | null =
  null;

function Harness(): null {
  const r = useOfflineProgressCheck();
  latest = { offlineData: r.offlineData, offlineDialogOpen: r.offlineDialogOpen };
  return null;
}

let root: Root | null = null;
let container: HTMLElement | null = null;
let fetchMock: ReturnType<typeof vi.fn>;
let resolvers: Array<(r: Response) => void> = [];

function offlineResponse(body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const SETTLED = {
  newState: { gameTick: 500, money: 900, resources: { iron: 50 } },
  ticksApplied: 400,
  elapsedSeconds: 400,
  stateVersion: 12,
  offlineSummary: {
    ticksApplied: 400,
    elapsedMs: 400_000,
    moneyEarned: 300,
    resourcesEarned: { iron: 45, copper: 0 },
    settledAt: "2026-12-03T00:00:00Z",
  },
};

async function render(): Promise<void> {
  await act(async () => {
    root!.render(createElement(Harness));
  });
}

async function respond(body: Record<string, unknown>, index = 0): Promise<void> {
  await act(async () => {
    resolvers[index]?.(offlineResponse(body));
    await new Promise((r) => setTimeout(r, 0));
  });
}

beforeEach(() => {
  h.user = { id: "user-1" };
  h.hydrated = true;
  h.applyServerState.mockClear();
  latest = null;
  resolvers = [];
  fetchMock = vi.fn(
    () =>
      new Promise<Response>((resolve) => {
        resolvers.push(resolve);
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
  }
  root = null;
  container?.remove();
  vi.unstubAllGlobals();
});

describe("useOfflineProgressCheck", () => {
  it("waits for store hydration, then runs exactly once", async () => {
    h.hydrated = false;
    await render();
    expect(fetchMock).not.toHaveBeenCalled();
    h.hydrated = true;
    await render();
    await render();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("applies the result and opens the dialog from offlineSummary even if the hook re-rendered mid-request", async () => {
    await render();
    // Unrelated re-renders (cloud sync markers, store updates) mid-flight.
    await render();
    await render();
    await respond(SETTLED);
    expect(h.applyServerState).toHaveBeenCalledTimes(1);
    expect(h.applyServerState.mock.calls[0][2]).toEqual({ stateVersion: 12 });
    expect(latest?.offlineDialogOpen).toBe(true);
    // Summary, not a client diff (diff would say 800 money / 45 iron).
    expect(latest?.offlineData).toEqual({
      money: 300,
      resources: { iron: 45 },
      ticksElapsed: 400,
    });
  });

  it("offlineSummary null → state applied, no dialog", async () => {
    await render();
    await respond({ ...SETTLED, offlineSummary: null });
    expect(h.applyServerState).toHaveBeenCalledTimes(1);
    expect(latest?.offlineDialogOpen).toBe(false);
  });

  it("drops the response when the user changed while the request was in flight", async () => {
    await render();
    h.user = { id: "user-2" };
    await render();
    await respond(SETTLED);
    expect(h.applyServerState).not.toHaveBeenCalled();
    expect(latest?.offlineDialogOpen).toBe(false);
    // The new user gets its own check.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("drops the response after unmount", async () => {
    await render();
    const pending = resolvers[0];
    await act(async () => {
      root!.unmount();
    });
    root = null;
    await act(async () => {
      pending?.(offlineResponse(SETTLED));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(h.applyServerState).not.toHaveBeenCalled();
  });

  it("skips signed-out users", async () => {
    h.user = null;
    await render();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
