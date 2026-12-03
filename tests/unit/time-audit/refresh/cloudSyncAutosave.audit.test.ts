/**
 * Time audit — area 7 (refresh / reconnection), findings S1 + S2.
 *
 * CloudSyncService owns `lastSyncAt`, which is the ONLY gate that lets
 * `useLiveServerTick` and `useOfflineProgressCheck` start. After a page
 * refresh the bootstrap path (AuthProvider.applyServerState) applies the
 * bootstrap gameState and calls `markHydrated()` + `startAutoSave()` but
 * never calls `load()`, so `lastSyncAt` stays null. The auto-save timer
 * cannot bump it either: with `lastAutoSaveAt === null` the wall-clock
 * branch computes `sinceLastSave = 0` and returns forever.
 *
 * Fixed (T2, 2026-12-03): markHydrated() stamps lastSyncAt and opens the
 * auto-save window; the beacon flush stamps lastSyncAt. The hooks no longer
 * gate on lastSyncAt at all (they gate on store hydration).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloudSyncService } from "@/lib/hooks/cloudSync/CloudSyncService";

function okSaveResponse(): Response {
  return new Response(
    JSON.stringify({
      saved: true,
      stateHash: "h",
      stateVersion: 2,
      validation: { isValid: true, riskLevel: "none" },
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

/** GET /api/game/state/sync — teaches the service its CAS base version. */
function okLoadResponse(): Response {
  return new Response(
    JSON.stringify({
      data: { fullState: { gameTick: 100 }, stateHash: "h0", stateVersion: 1 },
      isNew: false,
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

function postCalls(fetchMock: ReturnType<typeof vi.fn>): number {
  return fetchMock.mock.calls.filter(
    (c) => (c[1] as RequestInit | undefined)?.method === "POST",
  ).length;
}

/** Mirror of AuthProvider.applyServerState for a signed-in user. */
function bootstrapLikeAuthProvider(
  svc: CloudSyncService,
  getTick: () => number,
): void {
  svc.setUserId("user-1");
  svc.startAutoSave(getTick, () => ({ gameTick: getTick() }));
  svc.markHydrated();
}

describe("time-audit S1/S2 — CloudSyncService after refresh", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) =>
      init?.method === "POST" ? okSaveResponse() : okLoadResponse(),
    );
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("control: an explicit save() bumps lastSyncAt", async () => {
    const svc = new CloudSyncService();
    svc.setUserId("user-1");
    svc.markHydrated();
    svc.setKnownStateVersion(1);
    const r = await svc.save(() => 1, () => ({ gameTick: 1 }));
    expect(r.success).toBe(true);
    expect(svc.getState().lastSyncAt).not.toBeNull();
  });

  // FIXED (T2): markHydrated() stamps lastSyncAt (bootstrap is a sync point).
  it("bootstrap hydration leaves a non-null lastSyncAt", () => {
    const svc = new CloudSyncService();
    bootstrapLikeAuthProvider(svc, () => 100);
    expect(svc.getState().lastSyncAt).not.toBeNull();
    svc.stopAutoSave();
  });

  // FIXED (T2): the auto-save window opens at hydration instead of
  // reading a null lastAutoSaveAt as "0 ms since last save".
  it("auto-save fires within 10 minutes while the game tick advances", async () => {
    const svc = new CloudSyncService();
    let tick = 100;
    bootstrapLikeAuthProvider(svc, () => tick);
    for (let i = 0; i < 10; i++) {
      tick += 60; // server-applied progress changes the store tick
      await vi.advanceTimersByTimeAsync(60_000);
    }
    svc.stopAutoSave();
    expect(postCalls(fetchMock)).toBeGreaterThan(0);
  });

  it("auto-saves about every 5 minutes over 30 minutes after bootstrap (not every minute)", async () => {
    const svc = new CloudSyncService();
    let tick = 100;
    bootstrapLikeAuthProvider(svc, () => tick);
    for (let i = 0; i < 30; i++) {
      tick += 60;
      await vi.advanceTimersByTimeAsync(60_000);
    }
    svc.stopAutoSave();
    const posts = postCalls(fetchMock);
    expect(posts).toBeGreaterThanOrEqual(5);
    expect(posts).toBeLessThanOrEqual(6);
  });

  // FIXED (T2): a successful sendBeacon flush is a sync point too.
  it("visibility-hidden beacon flush makes lastSyncAt non-null", () => {
    const svc = new CloudSyncService();
    bootstrapLikeAuthProvider(svc, () => 100);
    vi.stubGlobal("navigator", { sendBeacon: vi.fn(() => true) });
    svc.flushSaveOnUnload(() => 100, () => ({ gameTick: 100 }));
    svc.stopAutoSave();
    expect(svc.getState().lastSyncAt).not.toBeNull();
  });

  it("documents current behavior: first hide after load ships a full-state beacon even with no local change", () => {
    // lastSavedGameTick is null after bootstrap, so the "nothing new" guard
    // is skipped and the (possibly stale, non-leader) tab state is sent.
    const svc = new CloudSyncService();
    bootstrapLikeAuthProvider(svc, () => 100);
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal("navigator", { sendBeacon });
    svc.flushSaveOnUnload(() => 100, () => ({ gameTick: 100 }));
    svc.stopAutoSave();
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });
});
