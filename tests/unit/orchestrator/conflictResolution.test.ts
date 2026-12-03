/**
 * Client side of the account-progress conflict:
 *   - state machine: RESOLVE_CONFLICT / SIGN_OUT leave `conflict`;
 *     RETRY still does not (no automatic loop).
 *   - event bridge: only an explicit, known choice reaches the orchestrator.
 *   - response parser: progress summaries are validated, never trusted.
 */

import { describe, expect, it, vi } from "vitest";

import { transition } from "@/lib/auth/orchestrator/state";
import {
  listenForConflictResolution,
  requestConflictResolution,
  BOOTSTRAP_RESOLVE_CONFLICT_EVENT,
} from "@/lib/auth/orchestrator/bootstrapRetryEvent";
import {
  parseBootstrapHttpResponse,
  parseBootstrapResponse,
} from "@/lib/auth/orchestrator/bootstrapResponseParser";

describe("orchestrator state machine — conflict exits", () => {
  it("RESOLVE_CONFLICT moves conflict -> resolving_session and blocks gameplay", () => {
    expect(transition("conflict", { type: "RESOLVE_CONFLICT" })).toEqual({
      nextStatus: "resolving_session",
      effects: ["block_gameplay"],
    });
  });

  it("RESOLVE_CONFLICT is ignored outside conflict", () => {
    for (const status of ["ready", "idle", "temporary_error", "recovery_required"] as const) {
      expect(transition(status, { type: "RESOLVE_CONFLICT" }).nextStatus).toBe(status);
    }
  });

  it("SIGN_OUT from conflict reaches signed_out (sign-out button used to be a no-op)", () => {
    expect(transition("conflict", { type: "SIGN_OUT" }).nextStatus).toBe("signed_out");
  });

  it("RETRY still never leaves conflict", () => {
    expect(transition("conflict", { type: "RETRY" }).nextStatus).toBe("conflict");
  });
});

describe("conflict resolution event bridge", () => {
  it("forwards keep_auth and keep_guest to the orchestrator", () => {
    const target = new EventTarget();
    const orchestrator = { resolveConflict: vi.fn() };
    const unsubscribe = listenForConflictResolution(orchestrator, target);

    requestConflictResolution("keep_auth", target);
    requestConflictResolution("keep_guest", target);
    expect(orchestrator.resolveConflict.mock.calls).toEqual([["keep_auth"], ["keep_guest"]]);

    unsubscribe();
    unsubscribe(); // idempotent
    requestConflictResolution("keep_auth", target);
    expect(orchestrator.resolveConflict).toHaveBeenCalledTimes(2);
  });

  it("never infers a choice from an unknown or missing payload", () => {
    const target = new EventTarget();
    const orchestrator = { resolveConflict: vi.fn() };
    listenForConflictResolution(orchestrator, target);
    target.dispatchEvent(new CustomEvent(BOOTSTRAP_RESOLVE_CONFLICT_EVENT));
    target.dispatchEvent(
      new CustomEvent(BOOTSTRAP_RESOLVE_CONFLICT_EVENT, { detail: { choice: "merge_both" } }),
    );
    expect(orchestrator.resolveConflict).not.toHaveBeenCalled();
  });
});

describe("bootstrap response parser — conflict summaries", () => {
  const base = {
    code: "ACCOUNT_PROGRESS_CONFLICT",
    conflictReason: "ACCOUNT_PROGRESS_CONFLICT",
    survivingUserId: "auth-1",
    archivedGuestId: "guest-1",
  };

  it("keeps well-formed summaries", () => {
    const summary = { money: 900, totalMoneyEarned: 50_000, buildingsCount: 9, gameTick: 7000 };
    const parsed = parseBootstrapHttpResponse(409, {
      ...base,
      authProgress: summary,
      guestProgress: { ...summary, money: 16_162 },
    });
    expect(parsed).toMatchObject({ authProgress: summary, guestProgress: { money: 16_162 } });
  });

  it("drops malformed summaries to null without rejecting the conflict", () => {
    const parsed = parseBootstrapResponse({
      ...base,
      authProgress: { money: "lots", totalMoneyEarned: 0, buildingsCount: 0, gameTick: 0 },
      guestProgress: { money: Number.NaN, totalMoneyEarned: 0, buildingsCount: 0, gameTick: 0 },
    });
    expect(parsed).toMatchObject({ code: "ACCOUNT_PROGRESS_CONFLICT", authProgress: null, guestProgress: null });
  });

  it("older servers without summaries still parse", () => {
    expect(parseBootstrapHttpResponse(409, base)).toMatchObject({
      authProgress: null,
      guestProgress: null,
    });
  });
});
