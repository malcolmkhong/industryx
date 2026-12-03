// set_payout_auto_collect — server-authoritative auto-collect setting.
//
// `payoutConfig` is server-owned (not in the sync allow-list) and the
// server tick reads `payoutConfig.autoCollect` when a payout cycle
// accrues, so the old client-only toggle never reached the server. The
// new action validates the payload, changes only `autoCollect`, and is
// idempotent (desired value, not "toggle").

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { validateSetPayoutAutoCollectAction } from "@/lib/game/production/engine/serverEngine.server";
import { dispatchAction } from "@/lib/game/actions/server/handlers/actionHandlers";
import {
  ACTION_ROUTE_PATHS,
  VALID_ACTIONS,
} from "@/lib/game/actions/server/shared/actionTypes";
import type { GameConfig } from "@/lib/game/config/types/gameConfig";
import type { GameState } from "@/lib/game/shared/types/types";

function makeState(autoCollect = true): Partial<GameState> {
  return {
    money: 1_000,
    totalMoneyEarned: 1_000,
    pendingPayout: 250,
    payoutConfig: {
      basePayoutInterval: 60,
      lastPayoutTick: 120,
      totalPayoutsReceived: 2,
      autoCollect,
    },
  } as Partial<GameState>;
}

describe("validateSetPayoutAutoCollectAction", () => {
  it.each([true, false])("sets autoCollect=%s and touches nothing else", (value) => {
    const state = makeState(!value);
    const result = validateSetPayoutAutoCollectAction(value, state);
    expect(result.valid).toBe(true);
    expect(result.correctedState).toEqual({
      payoutConfig: { ...state.payoutConfig, autoCollect: value },
    });
    // pending payouts are not collected by enabling auto-collect
    expect(result.correctedState).not.toHaveProperty("money");
    expect(result.correctedState).not.toHaveProperty("pendingPayout");
  });

  it("is idempotent (same value twice → same config)", () => {
    const state = makeState(false);
    const once = validateSetPayoutAutoCollectAction(false, state);
    expect(once.valid).toBe(true);
    expect(once.correctedState?.payoutConfig).toEqual(state.payoutConfig);
  });

  it.each([
    ["missing", undefined],
    ["string", "true"],
    ["number", 1],
    ["null", null],
    ["object", { autoCollect: true }],
  ])("rejects a non-boolean payload (%s)", (_label, value) => {
    const result = validateSetPayoutAutoCollectAction(value, makeState());
    expect(result.valid).toBe(false);
    expect(result.correctedState).toBeUndefined();
  });

  it("fails closed when the server payoutConfig is missing or invalid", () => {
    const missing = makeState();
    delete missing.payoutConfig;
    expect(validateSetPayoutAutoCollectAction(true, missing).valid).toBe(false);

    const invalid = makeState();
    (invalid.payoutConfig as unknown as Record<string, unknown>).autoCollect = "yes";
    expect(validateSetPayoutAutoCollectAction(true, invalid).valid).toBe(false);
  });

  it("does not mutate the input state", () => {
    const state = makeState(true);
    const before = structuredClone(state);
    validateSetPayoutAutoCollectAction(false, state);
    expect(state).toEqual(before);
  });
});

describe("set_payout_auto_collect action wiring", () => {
  it("is a registered action with a dedicated route", () => {
    expect(VALID_ACTIONS).toContain("set_payout_auto_collect");
    expect(ACTION_ROUTE_PATHS.set_payout_auto_collect).toBe(
      "/api/game/actions/set-payout-auto-collect",
    );
    const route = path.join(
      process.cwd(),
      "src/app/api/game/actions/set-payout-auto-collect/route.ts",
    );
    expect(existsSync(route)).toBe(true);
    expect(readFileSync(route, "utf8")).toContain('runActionCommand(request, "set_payout_auto_collect")');
  });

  it("dispatchAction routes the payload to the validator", async () => {
    const input = {
      action: "set_payout_auto_collect" as const,
      gameState: makeState(true),
      config: {} as GameConfig,
      serverState: {} as never,
      userId: "u1",
    };
    const ok = await dispatchAction({ ...input, payload: { autoCollect: false } });
    expect(ok.valid).toBe(true);
    expect(ok.correctedState?.payoutConfig?.autoCollect).toBe(false);

    const bad = await dispatchAction({ ...input, payload: { autoCollect: "false" } });
    expect(bad.valid).toBe(false);
  });
});
