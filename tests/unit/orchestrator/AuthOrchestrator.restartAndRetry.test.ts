// @vitest-environment happy-dom
/**
 * AuthOrchestrator — re-entry from terminal statuses + bootstrap-retry event.
 *
 *   - startup() while in temporary_error must re-enter the bootstrap flow
 *     (same as retry()) instead of staying stuck.
 *   - conflict / recovery_required are sticky: startup() must not
 *     re-bootstrap past them (explicit user action required).
 *   - The "industryx:bootstrap-retry" window event (dispatched by the
 *     bootstrap error screen) triggers orchestrator.retry(), and duplicate
 *     events while a retry is in flight start only one bootstrap.
 */

import { describe, expect, it, vi } from "vitest";
import { AuthOrchestrator } from "@/lib/auth/orchestrator";
import type {
  AuthOrchestratorBootstrapDeps,
  BootstrapResponseBody,
} from "@/lib/auth/orchestrator";
import {
  BOOTSTRAP_RETRY_EVENT,
  listenForBootstrapRetry,
  requestBootstrapRetry,
} from "@/lib/auth/orchestrator/bootstrapRetryEvent";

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
const UNAVAILABLE: BootstrapResponseBody = { code: "BOOTSTRAP_UNAVAILABLE" };
const CONFLICT: BootstrapResponseBody = {
  code: "ACCOUNT_PROGRESS_CONFLICT",
  conflictReason: "ACCOUNT_PROGRESS_CONFLICT",
  survivingUserId: "auth-1",
  archivedGuestId: "guest-old",
};
const RECOVERY: BootstrapResponseBody = { code: "STATE_RECOVERY_REQUIRED" };

function buildDeps(
  callBootstrap: AuthOrchestratorBootstrapDeps["callBootstrap"],
): AuthOrchestratorBootstrapDeps {
  return {
    isSupabaseConfigured: true,
    getDeviceId: vi.fn(() => "device-1"),
    getFingerprint: vi.fn(async () => null),
    getSession: vi.fn(async () => null),
    callBootstrap,
    applyServerState: vi.fn(),
    clearPreviousUserState: vi.fn(),
  } as unknown as AuthOrchestratorBootstrapDeps;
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

const settle = () => new Promise((r) => setTimeout(r, 20));

function sequence(...responses: BootstrapResponseBody[]) {
  const fn = vi.fn<AuthOrchestratorBootstrapDeps["callBootstrap"]>();
  for (const r of responses) fn.mockImplementationOnce(async () => r);
  fn.mockImplementation(async () => READY_GUEST);
  return fn;
}

describe("AuthOrchestrator — startup() re-entry from terminal statuses", () => {
  it("temporary_error + startup() bootstraps again and reaches ready", async () => {
    const callBootstrap = sequence(UNAVAILABLE);
    const deps = buildDeps(callBootstrap);
    const orch = new AuthOrchestrator();
    orch.attach(deps);

    const cleanupFirst = await orch.startup();
    await waitForStatus(orch, "temporary_error");
    cleanupFirst();
    expect(orch.getState().status).toBe("temporary_error");

    const cleanupSecond = await orch.startup();
    await waitForStatus(orch, "ready");
    expect(callBootstrap).toHaveBeenCalledTimes(2);
    expect(deps.applyServerState).toHaveBeenCalledTimes(1);
    cleanupSecond();
  });

  it("conflict + startup() stays conflict and does not re-bootstrap", async () => {
    const callBootstrap = sequence(CONFLICT);
    const deps = buildDeps(callBootstrap);
    const orch = new AuthOrchestrator();
    orch.attach(deps);

    const cleanupFirst = await orch.startup();
    await waitForStatus(orch, "conflict");
    cleanupFirst();

    const cleanupSecond = await orch.startup();
    await settle();
    expect(orch.getState().status).toBe("conflict");
    expect(callBootstrap).toHaveBeenCalledTimes(1);
    expect(deps.applyServerState).not.toHaveBeenCalled();
    cleanupSecond();
  });

  it("recovery_required + startup() stays recovery_required", async () => {
    const callBootstrap = sequence(RECOVERY);
    const deps = buildDeps(callBootstrap);
    const orch = new AuthOrchestrator();
    orch.attach(deps);

    const cleanupFirst = await orch.startup();
    await waitForStatus(orch, "recovery_required");
    cleanupFirst();

    const cleanupSecond = await orch.startup();
    await settle();
    expect(orch.getState().status).toBe("recovery_required");
    expect(callBootstrap).toHaveBeenCalledTimes(1);
    cleanupSecond();
  });
});

describe("bootstrap-retry event → orchestrator.retry()", () => {
  it("the window event triggers a retry from temporary_error", async () => {
    const callBootstrap = sequence(UNAVAILABLE);
    const deps = buildDeps(callBootstrap);
    const orch = new AuthOrchestrator();
    orch.attach(deps);
    const cleanup = await orch.startup();
    await waitForStatus(orch, "temporary_error");

    const unsubscribe = listenForBootstrapRetry(orch);
    requestBootstrapRetry();
    await waitForStatus(orch, "ready");
    expect(callBootstrap).toHaveBeenCalledTimes(2);

    unsubscribe();
    cleanup();
  });

  it("duplicate events while a retry is in flight start only one bootstrap", async () => {
    const callBootstrap = sequence(UNAVAILABLE);
    const deps = buildDeps(callBootstrap);
    const orch = new AuthOrchestrator();
    orch.attach(deps);
    const cleanup = await orch.startup();
    await waitForStatus(orch, "temporary_error");

    const unsubscribe = listenForBootstrapRetry(orch);
    window.dispatchEvent(new CustomEvent(BOOTSTRAP_RETRY_EVENT));
    window.dispatchEvent(new CustomEvent(BOOTSTRAP_RETRY_EVENT));
    requestBootstrapRetry();
    await waitForStatus(orch, "ready");
    await settle();
    expect(callBootstrap).toHaveBeenCalledTimes(2);

    unsubscribe();
    cleanup();
  });

  it("unsubscribe stops forwarding events", () => {
    const retry = vi.fn();
    const unsubscribe = listenForBootstrapRetry({ retry });
    requestBootstrapRetry();
    expect(retry).toHaveBeenCalledTimes(1);
    unsubscribe();
    unsubscribe(); // idempotent
    requestBootstrapRetry();
    expect(retry).toHaveBeenCalledTimes(1);
  });
});
