import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CloudSyncService,
  withLocalClientOwnedFields,
} from "@/lib/hooks/cloudSync/CloudSyncService";
import { useGameStore } from "@/lib/game/state/store";

describe("CloudSyncService.load", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not silently accept an isNew load response without initialized state", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue({
      status: 200,
      json: async () => ({ isNew: true, data: null }),
    } as Response);

    const service = new CloudSyncService();
    service.setUserId("user-1");

    const result = await service.load();

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/initialized game state/);
    expect(service.getBlockedState()?.code).toBe("SERVER_UNAVAILABLE");
  });
});

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function conflict(stateVersion: number, gameTick: number): Response {
  return json(
    {
      code: "STATE_VERSION_CONFLICT",
      serverState: { fullState: { gameTick }, stateVersion, stateHash: `h${stateVersion}` },
    },
    409,
  );
}

function saved(stateVersion: number): Response {
  return json({ saved: true, stateVersion, stateHash: `h${stateVersion}` });
}

function sentVersions(fetchMock: ReturnType<typeof vi.fn>): unknown[] {
  return fetchMock.mock.calls
    .filter((c) => (c[1] as RequestInit | undefined)?.method === "POST")
    .map((c) => JSON.parse(String((c[1] as RequestInit).body)).clientStateVersion);
}

function hydratedService(version: number | null): CloudSyncService {
  const svc = new CloudSyncService();
  svc.setUserId("user-1");
  svc.markHydrated(100);
  if (version !== null) svc.setKnownStateVersion(version);
  return svc;
}

describe("CloudSyncService — state_version CAS base", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    useGameStore.setState({ hydrated: true, gameTick: 100 } as never);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("setKnownStateVersion only moves forward unless forced", () => {
    const svc = new CloudSyncService();
    svc.setKnownStateVersion(5);
    svc.setKnownStateVersion(3);
    expect(svc.getServerAuthority().serverStateVersion).toBe(5);
    svc.setKnownStateVersion(7);
    expect(svc.getServerAuthority().serverStateVersion).toBe(7);
    svc.setKnownStateVersion(2, { force: true });
    expect(svc.getServerAuthority().serverStateVersion).toBe(2);
    svc.setKnownStateVersion(Number.NaN);
    expect(svc.getServerAuthority().serverStateVersion).toBe(2);
  });

  it("resetServerAuthority forgets the previous identity's version", () => {
    const svc = new CloudSyncService();
    svc.setKnownStateVersion(9);
    svc.resetServerAuthority();
    expect(svc.getServerAuthority().serverStateVersion).toBeNull();
  });

  it("sends the known version as clientStateVersion", async () => {
    fetchMock.mockResolvedValueOnce(saved(6));
    const svc = hydratedService(5);
    const r = await svc.save(() => 100, () => ({ gameTick: 100 }));
    expect(r.success).toBe(true);
    expect(sentVersions(fetchMock)).toEqual([5]);
    expect(svc.getServerAuthority().serverStateVersion).toBe(6);
  });

  it("learns the version from GET before the first save when unknown (fresh bootstrap)", async () => {
    fetchMock
      .mockResolvedValueOnce(
        json({ data: { fullState: { gameTick: 100 }, stateVersion: 12, stateHash: "h12" } }),
      )
      .mockResolvedValueOnce(saved(13));
    const svc = hydratedService(null);
    const r = await svc.save(() => 100, () => ({ gameTick: 100 }));
    expect(r.success).toBe(true);
    expect(fetchMock.mock.calls[0][1]?.method).toBeUndefined(); // GET
    expect(sentVersions(fetchMock)).toEqual([12]);
  });

  it("an ordinary version race: applies the server row and retries once, no banner", async () => {
    fetchMock.mockResolvedValueOnce(conflict(8, 140)).mockResolvedValueOnce(saved(9));
    const svc = hydratedService(5);
    const r = await svc.save(
      () => useGameStore.getState().gameTick,
      () => ({ trackedQuest: "q1" }),
    );
    expect(r.success).toBe(true);
    expect(sentVersions(fetchMock)).toEqual([5, 8]);
    // Retry resends the same client snapshot (server keeps only client-owned fields).
    const bodies = fetchMock.mock.calls.map((c) => JSON.parse(String(c[1].body)).gameState);
    expect(bodies[1]).toEqual({ trackedQuest: "q1" });
    expect(useGameStore.getState().gameTick).toBe(140);
    expect(svc.getBlockedState()).toBeNull();
    expect(svc.getServerAuthority().serverStateVersion).toBe(9);
  });

  it("after a 409 retry the store keeps LOCAL client-owned settings, server economy", async () => {
    useGameStore.setState({
      hydrated: true,
      gameTick: 100,
      money: 50,
      trackedQuest: "q-local",
      autoSellResources: ["iron"],
      blueprints: [{ id: "bp-local" }],
    } as never);
    fetchMock
      .mockResolvedValueOnce(
        json(
          {
            code: "STATE_VERSION_CONFLICT",
            serverState: {
              fullState: {
                gameTick: 140,
                money: 999,
                trackedQuest: "q-server",
                autoSellResources: [],
                blueprints: [],
              },
              stateVersion: 8,
              stateHash: "h8",
            },
          },
          409,
        ),
      )
      .mockResolvedValueOnce(saved(9));
    const svc = hydratedService(5);
    const r = await svc.save(
      () => useGameStore.getState().gameTick,
      () => ({ trackedQuest: "q-local", autoSellResources: ["iron"], blueprints: [{ id: "bp-local" }] }),
    );
    expect(r.success).toBe(true);
    const s = useGameStore.getState() as unknown as Record<string, unknown>;
    expect(s.gameTick).toBe(140);
    expect(s.money).toBe(999);
    expect(s.trackedQuest).toBe("q-local");
    expect(s.autoSellResources).toEqual(["iron"]);
    expect(s.blueprints).toEqual([{ id: "bp-local" }]);
  });

  it("withLocalClientOwnedFields overlays only the allow-listed fields", () => {
    expect(
      withLocalClientOwnedFields(
        { money: 1, trackedQuest: "s", blueprints: [] },
        { money: 2, trackedQuest: "l", autoSellResources: ["oil"] },
      ),
    ).toEqual({ money: 1, trackedQuest: "l", blueprints: [], autoSellResources: ["oil"] });
  });

  it("a guest service (no user id) never saves or flushes", async () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal("navigator", { sendBeacon });
    const svc = new CloudSyncService();
    svc.setUserId(null);
    svc.markHydrated(100);
    svc.setKnownStateVersion(5);
    const r = await svc.save(() => 101, () => ({}));
    expect(r.success).toBe(false);
    svc.flushSaveOnUnload(() => 101, () => ({}));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it("a second consecutive conflict shows the MIGRATION_REJECTED banner", async () => {
    fetchMock.mockResolvedValueOnce(conflict(8, 140)).mockResolvedValueOnce(conflict(9, 150));
    const svc = hydratedService(5);
    const r = await svc.save(() => 100, () => ({}));
    expect(r.success).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(svc.getBlockedState()?.code).toBe("MIGRATION_REJECTED");
  });

  it("markHydrated(serverTick) suppresses an unload beacon when nothing changed", () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal("navigator", { sendBeacon });
    const svc = hydratedService(5);
    svc.flushSaveOnUnload(() => 100, () => ({}));
    expect(sendBeacon).not.toHaveBeenCalled();
    svc.flushSaveOnUnload(() => 101, () => ({}));
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });
});
