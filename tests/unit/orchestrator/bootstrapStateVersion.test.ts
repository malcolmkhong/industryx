// Bootstrap carries the server `state_version` of its game state so the
// client's first cloud save has a CAS base without an extra state GET.

import { describe, expect, it } from "vitest";

import { parseBootstrapResponse } from "@/lib/auth/orchestrator/bootstrapResponseParser";
import { bootstrapResultToHttpContract } from "@/lib/auth/server/bootstrapHttpContract.server";
import { createStubServerData } from "@/lib/game/state/initialClientState";
import { isValidServerGameData } from "@/lib/game/state/persistence/serverGameDataSchema";

const gameState = createStubServerData();

function readyBody(extra: Record<string, unknown> = {}) {
  return {
    code: "BOOTSTRAP_READY",
    userId: "u1",
    isGuest: false,
    isNewUser: false,
    source: "auth",
    hasGameState: true,
    needsStateLoad: false,
    gameState,
    ...extra,
  };
}

describe("bootstrap stateVersion", () => {
  it("fixture is a valid server game state", () => {
    expect(isValidServerGameData(gameState)).toBe(true);
  });

  it("HTTP contract ships the ready payload's stateVersion", () => {
    const contract = bootstrapResultToHttpContract({
      kind: "ready",
      ready: {
        userId: "u1",
        bindingId: "b1",
        isGuest: false,
        isNewUser: false,
        source: "auth",
        hasGameState: true,
        needsStateLoad: false,
        gameState,
        stateVersion: 17,
      },
    });
    expect(contract.status).toBe(200);
    expect((contract.body as { stateVersion?: unknown }).stateVersion).toBe(17);
  });

  it("parser keeps a valid stateVersion and defaults a missing one to null", () => {
    const withVersion = parseBootstrapResponse(readyBody({ stateVersion: 17 }));
    expect(withVersion && "stateVersion" in withVersion && withVersion.stateVersion).toBe(17);
    const without = parseBootstrapResponse(readyBody());
    expect(without && "stateVersion" in without ? without.stateVersion : "absent").toBeNull();
  });

  it("parser rejects a malformed stateVersion (fail closed)", () => {
    expect(parseBootstrapResponse(readyBody({ stateVersion: -1 }))).toBeNull();
    expect(parseBootstrapResponse(readyBody({ stateVersion: 1.5 }))).toBeNull();
    expect(parseBootstrapResponse(readyBody({ stateVersion: "3" }))).toBeNull();
  });
});
