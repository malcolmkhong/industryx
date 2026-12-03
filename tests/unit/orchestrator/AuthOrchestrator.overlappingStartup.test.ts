/**
 * AuthOrchestrator — overlapping startup() callers.
 *
 * Regression for the strict-mode "$0 money" bug: the app shares ONE
 * orchestrator singleton. React strict mode mounts AuthProvider, unmounts
 * it, and mounts it again, so startup() can run twice and the FIRST
 * caller's cleanup can fire after the SECOND startup. Previously that
 * late cleanup bumped requestVersion (silently cancelling the live
 * bootstrap → status stuck at "idle") and unsubscribed the successor's
 * auth subscription.
 */

import { describe, expect, it, vi } from "vitest";
import type { Session } from "@supabase/supabase-js";
import { AuthOrchestrator } from "@/lib/auth/orchestrator";
import type {
  AuthOrchestratorBootstrapDeps,
  BootstrapResponseBody,
} from "@/lib/auth/orchestrator";

const READY_GUEST: BootstrapResponseBody = {
  code: "BOOTSTRAP_READY",
  userId: "guest-1",
  isGuest: true,
  isNewUser: false,
  source: "deviceId",
  hasGameState: true,
  needsStateLoad: false,
  gameState: { money: 2000 },
};

function buildDeps(
  callBootstrap: AuthOrchestratorBootstrapDeps["callBootstrap"] = vi.fn(
    async () => READY_GUEST,
  ),
) {
  const handlers = new Set<(session: Session | null) => void>();
  const onAuthStateChange = vi.fn((handler: (s: Session | null) => void) => {
    handlers.add(handler);
    return () => {
      handlers.delete(handler);
    };
  });
  const deps = {
    isSupabaseConfigured: true,
    getDeviceId: vi.fn(() => "device-1"),
    getFingerprint: vi.fn(async () => null),
    getSession: vi.fn(async () => null),
    callBootstrap,
    applyServerState: vi.fn(),
    clearPreviousUserState: vi.fn(),
    onAuthStateChange,
  } as unknown as AuthOrchestratorBootstrapDeps;
  return { deps, handlers, onAuthStateChange };
}

async function waitForStatus(
  orch: AuthOrchestrator,
  status: string,
  timeoutMs = 1000,
): Promise<void> {
  const start = Date.now();
  while (orch.getState().status !== status) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(
        `Timed out waiting for "${status}" (current="${orch.getState().status}")`,
      );
    }
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("AuthOrchestrator — overlapping startup() callers", () => {
  it("first caller's late cleanup does not cancel the second bootstrap", async () => {
    const callBootstrap = vi.fn(async () => READY_GUEST);
    const { deps, handlers } = buildDeps(callBootstrap);
    const orch = new AuthOrchestrator();
    orch.attach(deps);

    const cleanupFirst = await orch.startup();
    const cleanupSecond = await orch.startup();
    // Strict-mode order: mount 1's deferred cleanup lands after mount 2.
    cleanupFirst();

    await waitForStatus(orch, "ready");
    expect(callBootstrap).toHaveBeenCalledTimes(1);
    expect(deps.applyServerState).toHaveBeenCalledTimes(1);
    // Exactly one live auth subscription: the second caller's.
    expect(handlers.size).toBe(1);

    cleanupSecond();
    expect(handlers.size).toBe(0);
  });

  it("superseding startup releases the previous auth subscription", async () => {
    const { deps, handlers, onAuthStateChange } = buildDeps();
    const orch = new AuthOrchestrator();
    orch.attach(deps);

    const cleanupFirst = await orch.startup();
    expect(handlers.size).toBe(1);
    const cleanupSecond = await orch.startup();
    expect(onAuthStateChange).toHaveBeenCalledTimes(2);
    expect(handlers.size).toBe(1);

    // Cleanups are idempotent and only touch their own subscription.
    cleanupFirst();
    cleanupFirst();
    expect(handlers.size).toBe(1);
    await waitForStatus(orch, "ready");
    cleanupSecond();
    expect(handlers.size).toBe(0);
  });

  it("cancelling the current startup mid-flight resets to idle so a later startup works", async () => {
    let resolveFirst: (v: BootstrapResponseBody | null) => void = () => {};
    const callBootstrap = vi
      .fn<AuthOrchestratorBootstrapDeps["callBootstrap"]>()
      .mockImplementationOnce(
        () =>
          new Promise<BootstrapResponseBody | null>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementation(async () => READY_GUEST);
    const { deps } = buildDeps(callBootstrap);
    const orch = new AuthOrchestrator();
    orch.attach(deps);

    const cleanupFirst = await orch.startup();
    await waitForStatus(orch, "bootstrapping");
    cleanupFirst();
    // No successor: must not strand the orchestrator mid-flight.
    expect(orch.getState().status).toBe("idle");

    // The cancelled response arrives late and is dropped as stale.
    resolveFirst(READY_GUEST);
    await new Promise((r) => setTimeout(r, 10));
    expect(orch.getState().status).toBe("idle");
    expect(deps.applyServerState).not.toHaveBeenCalled();

    const cleanupSecond = await orch.startup();
    await waitForStatus(orch, "ready");
    expect(callBootstrap).toHaveBeenCalledTimes(2);
    expect(deps.applyServerState).toHaveBeenCalledTimes(1);
    cleanupSecond();
  });

  it("current cleanup leaves terminal statuses untouched", async () => {
    const { deps } = buildDeps();
    const orch = new AuthOrchestrator();
    orch.attach(deps);
    const cleanup = await orch.startup();
    await waitForStatus(orch, "ready");
    cleanup();
    expect(orch.getState().status).toBe("ready");
  });
});
