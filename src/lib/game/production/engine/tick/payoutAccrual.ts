// Server-side payout accrual (SERVER_TIME_AUDIT T13).
//
// Ported from the removed client tick (`src/lib/game/actions/gameTick.ts`,
// deleted in 7aa6459c "harden server-authoritative gameplay"; payout block
// at L811-879 of 7aa6459c~1). The rules are reproduced exactly:
//
//   ticksSinceLastPayout = gameTick(after increment) - payoutConfig.lastPayoutTick
//   if ticksSinceLastPayout >= payoutConfig.basePayoutInterval
//      AND state.buildings.length > 0 (all buildings, active or not):
//     amount = computePayout(state, cache).amountPerCycle   (already floored)
//     if amount > 0:
//       autoCollect → money += amount, totalMoneyEarned += amount
//       else        → pendingPayout += amount (no totalMoneyEarned until
//                     the collect_payout action credits it)
//       payoutHistory = [...payoutHistory.slice(-9), record]   (cap 10)
//       payoutConfig.lastPayoutTick = gameTick
//       payoutConfig.totalPayoutsReceived += 1
//     (amount <= 0 → nothing changes; the gate re-checks next tick, which
//      is the client behaviour: lastPayoutTick only moves on a real payout)
//
// Client-only side effects (sounds, notifications, milestone fanfare) are
// presentation and intentionally not ported.
//
// The function is pure with respect to its inputs: it returns the patch
// to apply; the caller (runServerTicks) owns the cloned state. Every
// numeric input/output is checked for finiteness and invalid persisted
// payout state fails closed with a RangeError (SEC-002 / SEC-006 /
// SEC-007), like `resolveCapacityForResource` in runServerTicks.

import type { PayoutRecord, ServerGameData } from "../../../shared/types/types";
import {
  computePayout,
  type GameDefs,
  type MultiplierCache,
} from "../../productionCalculator";

/** Max payout records kept on state (client kept `slice(-9)` + new = 10). */
export const PAYOUT_HISTORY_LIMIT = 10;

export interface PayoutTickPatch {
  money: number;
  totalMoneyEarned: number;
  pendingPayout: number;
  payoutConfig: ServerGameData["payoutConfig"];
  payoutHistory: PayoutRecord[];
}

function fail(message: string): never {
  throw new RangeError(`[payoutAccrual] ${message}`);
}

function requireFinite(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`${name} must be a finite number, got ${String(value)}`);
  }
  return value;
}

/**
 * Validate the persisted payout state. Missing / non-finite fields fail
 * closed — a corrupt row must not silently mint or skip payouts.
 */
export function assertValidPayoutState(state: ServerGameData): void {
  const cfg = state.payoutConfig as unknown;
  if (cfg === null || typeof cfg !== "object") {
    fail("payoutConfig missing");
  }
  const c = cfg as Record<string, unknown>;
  const interval = requireFinite("payoutConfig.basePayoutInterval", c.basePayoutInterval);
  if (interval <= 0) {
    fail(`payoutConfig.basePayoutInterval must be > 0, got ${interval}`);
  }
  requireFinite("payoutConfig.lastPayoutTick", c.lastPayoutTick);
  const total = requireFinite("payoutConfig.totalPayoutsReceived", c.totalPayoutsReceived);
  if (total < 0) fail(`payoutConfig.totalPayoutsReceived must be >= 0, got ${total}`);
  if (typeof c.autoCollect !== "boolean") {
    fail("payoutConfig.autoCollect must be a boolean");
  }
  const pending = requireFinite("pendingPayout", state.pendingPayout);
  if (pending < 0) fail(`pendingPayout must be >= 0, got ${pending}`);
  if (!Array.isArray(state.payoutHistory)) {
    fail("payoutHistory must be an array");
  }
}

/**
 * Pure: is a payout cycle due on `gameTick` (already incremented)?
 * Mirrors the client gate exactly.
 */
export function isPayoutDue(state: ServerGameData, gameTick: number): boolean {
  const ticksSinceLastPayout = gameTick - state.payoutConfig.lastPayoutTick;
  return (
    ticksSinceLastPayout >= state.payoutConfig.basePayoutInterval &&
    state.buildings.length > 0
  );
}

/**
 * Advance payout accrual by one tick. `state.gameTick` must already be the
 * post-increment tick (runServerTicks increments first, as the client did).
 * Returns `null` when nothing changes this tick.
 */
export function advancePayoutTick(
  state: ServerGameData,
  cache: MultiplierCache,
  defs: GameDefs,
): PayoutTickPatch | null {
  assertValidPayoutState(state);
  const gameTick = requireFinite("gameTick", state.gameTick);
  if (!isPayoutDue(state, gameTick)) return null;

  const amount = requireFinite(
    "payout amountPerCycle",
    computePayout(state, cache, defs).amountPerCycle,
  );
  if (amount <= 0) return null;

  const activeBuildings = state.buildings.filter((b) => b.active);
  const avgEfficiency =
    activeBuildings.length > 0
      ? activeBuildings.reduce((sum, b) => sum + b.efficiency, 0) /
        activeBuildings.length
      : 0;

  const record: PayoutRecord = {
    tick: gameTick,
    amount,
    buildingCount: activeBuildings.length,
    efficiency: requireFinite("payout record efficiency", avgEfficiency),
  };

  let money = state.money;
  let totalMoneyEarned = state.totalMoneyEarned;
  let pendingPayout = state.pendingPayout;
  if (state.payoutConfig.autoCollect) {
    money += amount;
    totalMoneyEarned += amount;
  } else {
    pendingPayout += amount;
  }

  return {
    money: requireFinite("money", money),
    totalMoneyEarned: requireFinite("totalMoneyEarned", totalMoneyEarned),
    pendingPayout: requireFinite("pendingPayout", pendingPayout),
    payoutConfig: {
      ...state.payoutConfig,
      lastPayoutTick: gameTick,
      totalPayoutsReceived: state.payoutConfig.totalPayoutsReceived + 1,
    },
    payoutHistory: [
      ...state.payoutHistory.slice(-(PAYOUT_HISTORY_LIMIT - 1)),
      record,
    ],
  };
}
