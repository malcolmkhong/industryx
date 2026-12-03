// Client toggleAutoCollect: goes through the server action and only
// applies the server-confirmed payoutConfig (never a local-only flip).

import { beforeEach, describe, expect, it, vi } from "vitest";

const { validateActionWithServer } = vi.hoisted(() => ({
  validateActionWithServer: vi.fn(),
}));

vi.mock("@/lib/game/actions/client/actionValidator", () => ({ validateActionWithServer }));
vi.mock("@/lib/game/audio/soundEngine", () => ({ soundEngine: { play: vi.fn() } }));

import { createPayoutActions } from "@/lib/game/state/store-actions/payouts/payoutsActions";

type Cfg = { basePayoutInterval: number; lastPayoutTick: number; totalPayoutsReceived: number; autoCollect: boolean };

function harness(autoCollect: boolean) {
  const state = {
    payoutConfig: { basePayoutInterval: 60, lastPayoutTick: 0, totalPayoutsReceived: 0, autoCollect } as Cfg,
    pendingPayout: 0,
    addNotification: vi.fn(),
  };
  const set = vi.fn((patch: Partial<typeof state>) => Object.assign(state, patch));
  const get = () => state;
  const actions = createPayoutActions(set as never, get as never);
  return { state, set, actions };
}

beforeEach(() => validateActionWithServer.mockReset());

describe("toggleAutoCollect (server-authoritative)", () => {
  it("sends the desired value and applies the server-confirmed config", async () => {
    const h = harness(true);
    validateActionWithServer.mockResolvedValue({
      approved: true,
      correctedState: { payoutConfig: { ...h.state.payoutConfig, autoCollect: false } },
    });
    await h.actions.toggleAutoCollect();
    expect(validateActionWithServer).toHaveBeenCalledWith(
      "set_payout_auto_collect",
      { autoCollect: false },
      expect.any(String),
    );
    expect(h.state.payoutConfig.autoCollect).toBe(false);
  });

  it("uses the Switch's checked value when given (idempotent)", async () => {
    const h = harness(true);
    validateActionWithServer.mockResolvedValue({
      approved: true,
      correctedState: { payoutConfig: { ...h.state.payoutConfig, autoCollect: true } },
    });
    await h.actions.toggleAutoCollect(true);
    expect(validateActionWithServer.mock.calls[0][1]).toEqual({ autoCollect: true });
    expect(h.state.payoutConfig.autoCollect).toBe(true);
  });

  it("server rejection leaves the client config unchanged", async () => {
    const h = harness(true);
    validateActionWithServer.mockResolvedValue({ approved: false, error: "nope" });
    await h.actions.toggleAutoCollect();
    expect(h.set).not.toHaveBeenCalled();
    expect(h.state.payoutConfig.autoCollect).toBe(true);
    expect(h.state.addNotification).toHaveBeenCalledWith("error", "nope");
  });

  it("missing confirmation leaves the client config unchanged", async () => {
    const h = harness(false);
    validateActionWithServer.mockResolvedValue({ approved: true, correctedState: {} });
    await h.actions.toggleAutoCollect();
    expect(h.set).not.toHaveBeenCalled();
    expect(h.state.payoutConfig.autoCollect).toBe(false);
  });
});
