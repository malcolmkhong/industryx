// ============================================
// offlineProgressSettlement — core of POST /api/game/state/offline-progress.
//
// Settles the remaining elapsed gap with the SAME tick math as the
// action/live-tick path (`computeTickSettlement`) and claims the pending
// server-owned `_offlineSettlement` summary in one state_version CAS
// write. Because every settlement path CASes on state_version and
// advances `last_tick_at` only by consumed time, the same interval can
// never be credited twice, whichever request lands first (T1/T10/T11).
// ============================================

import {
  saveServerGameStateOptimistic,
  type ServerGameStateForTick,
} from "@/lib/db/game/serverGameState";
import { asFullState, stripUIFields } from "@/lib/db/game/serverGameStatePayload";
import type { Json } from "@/lib/db/types";
import type { GameConfig } from "@/lib/game/config/config";
import type { ProductionSnapshot } from "@/lib/game/production/productionCalculator";
import { runServerTicks } from "@/lib/game/production/engine/serverEngine.server";
import {
  computeTickSettlement,
  type TickSettlement,
  type TickSettlementConfig,
} from "@/lib/game/production/engine/tick/elapsedTickSettlement";
import { buildMarketSupplyProjection } from "@/lib/game/production/snapshot/marketSupplyProjection";
import type { ServerGameData } from "@/lib/game/shared/types/types";
import { buildDenormalizedStatePatchFields } from "./denormalizedStatePatch";
import {
  foldOfflineSettlement,
  readOfflineSettlementSummary,
  withoutOfflineSettlement,
  type OfflineSettlementSummary,
} from "./offlineSettlementSummary";

export interface OfflineProgressInput {
  userId: string;
  serverState: ServerGameStateForTick;
  /** Narrowed `serverState.full_state`. */
  fullState: ServerGameData;
  gameSpeed: number;
  config: GameConfig;
  settlementConfig: TickSettlementConfig;
  serverNow: string;
  serverNowMs: number;
  lastTickMs: number;
}

export type OfflineProgressOutcome =
  | {
      kind: "noop";
      settlement: TickSettlement;
      stateVersion: number;
      newState: ServerGameData;
    }
  | {
      kind: "settled";
      settlement: TickSettlement;
      stateVersion: number;
      newState: ServerGameData;
      newGameTick: number;
      newMoney: number;
      productionSnapshot: ProductionSnapshot | null;
      summary: OfflineSettlementSummary | null;
    }
  | { kind: "cas_failed"; expectedVersion: number }
  | { kind: "invalid"; status: number; error: string; code: string };

export async function settleOfflineProgress(
  input: OfflineProgressInput,
): Promise<OfflineProgressOutcome> {
  const { userId, serverState, fullState, gameSpeed, config, settlementConfig, serverNow } = input;

  const currentVersion = Number(serverState.state_version);
  if (!Number.isInteger(currentVersion) || currentVersion < 0) {
    return { kind: "invalid", status: 503, error: "Invalid state version", code: "INVALID_STATE_VERSION" };
  }
  const previousGameTick = Number(serverState.game_tick);
  if (!Number.isInteger(previousGameTick) || previousGameTick < 0) {
    return { kind: "invalid", status: 503, error: "Invalid game tick", code: "INVALID_GAME_TICK" };
  }

  const settlement = computeTickSettlement(
    input.lastTickMs,
    input.serverNowMs,
    gameSpeed,
    settlementConfig,
  );
  const pending = readOfflineSettlementSummary(fullState as unknown as Record<string, unknown>);
  const offlineGap = settlement.ticks > 0 && settlement.elapsedMs >= settlementConfig.minOfflineMs;

  // Nothing to claim and no offline-sized gap: leave the row (and the
  // sub-floor remainder) untouched; live ticks / actions settle it.
  if (!offlineGap && !pending) {
    return { kind: "noop", settlement, stateVersion: currentVersion, newState: fullState };
  }

  let nextState: ServerGameData = fullState;
  let productionSnapshot: ProductionSnapshot | null = null;
  let nextTickAt: string | null = null;
  if (settlement.ticks > 0) {
    // runServerTicks throws on engine errors; the route maps that to 500.
    const result = runServerTicks(fullState, settlement.ticks, config);
    productionSnapshot = result.productionSnapshot;
    nextState = foldOfflineSettlement(
      fullState,
      result.newState,
      settlement,
      settlementConfig.minOfflineMs,
      serverNow,
    );
    nextTickAt =
      settlement.nextCursorMs === input.serverNowMs
        ? serverNow
        : new Date(settlement.nextCursorMs).toISOString();
  }

  const newMoney = Number(nextState.money);
  if (!Number.isFinite(newMoney) || newMoney < 0) {
    console.error("[OfflineAPI] Engine returned invalid money:", nextState.money);
    return { kind: "invalid", status: 500, error: "Engine produced invalid state", code: "INVALID_MONEY" };
  }

  const summary = readOfflineSettlementSummary(nextState as unknown as Record<string, unknown>);
  const claimedState = withoutOfflineSettlement(nextState);
  const newGameTick = previousGameTick + settlement.ticks;
  const nextVersion = currentVersion + 1;

  const denormalizedFields = buildDenormalizedStatePatchFields(
    claimedState as unknown as Record<string, unknown>,
    serverState,
  );
  const updated = await saveServerGameStateOptimistic(userId, currentVersion, {
    // C-003: strip UI keys before coercing to full_state.
    full_state: asFullState(stripUIFields(claimedState as unknown as Record<string, unknown>)),
    ...(productionSnapshot
      ? {
          // C-002: server-only supply projection column.
          market_supply: buildMarketSupplyProjection(productionSnapshot, serverNow) as unknown as Json,
        }
      : {}),
    ...denormalizedFields,
    game_tick: newGameTick,
    state_version: nextVersion,
    ...(nextTickAt ? { last_tick_at: nextTickAt, last_saved_at: serverNow } : {}),
  }).catch((err) => {
    console.error("[OfflineAPI] CAS write failed:", err);
    return null;
  });
  if (!updated) return { kind: "cas_failed", expectedVersion: currentVersion };

  return {
    kind: "settled",
    settlement,
    stateVersion: nextVersion,
    newState: claimedState,
    newGameTick,
    newMoney,
    productionSnapshot,
    summary,
  };
}
