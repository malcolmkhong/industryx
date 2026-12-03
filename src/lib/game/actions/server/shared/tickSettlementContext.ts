// ============================================
// tickSettlementContext — ONE loader for everything elapsed-time
// settlement needs: the engine GameConfig and the tick tunables.
//
// Used by both settlement entry points:
//   - action / live-tick path (`applyElapsedTicks`)
//   - offline-progress route (`/api/game/state/offline-progress`)
// so the same interval settles identically (same buildings, recipes,
// workers, weather, transport, prestige bonuses, mega projects, research,
// tick interval and catch-up cap) no matter which request runs first.
// Previously the offline route hand-built a reduced config (empty
// transport / prestige bonuses / mega projects), so the same absence could
// pay differently depending on request order.
//
// Fail-closed (SEC-002): throws when the balance, the game config or the
// tick tunables are unavailable or invalid. Callers map that to 503.
// ============================================

import { fetchGameConfigFromSupabase } from "@/lib/db/config/serverConfigFetcher";
import type { GameConfig } from "@/lib/game/config/config";
import { getGameLimits } from "@/lib/game/config/balance/balanceConfig";
import { ensureConfigLoaded } from "@/lib/game/config/server/configLoader.server";
import {
  tickSettlementConfigFromGameConfigRow,
  type TickSettlementConfig,
} from "@/lib/game/production/engine/tick/elapsedTickSettlement";

export interface TickSettlementContext {
  config: GameConfig;
  settlementConfig: TickSettlementConfig;
}

export class TickSettlementContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TickSettlementContextError";
  }
}

export async function loadTickSettlementContext(): Promise<TickSettlementContext> {
  // Balance (limits.maxTickRatePerSecond + engine balance) must be loaded.
  const balanceLoad = await ensureConfigLoaded();
  if (!balanceLoad.ok) {
    throw new TickSettlementContextError(
      `[tickSettlement] Balance config unavailable: ${balanceLoad.error ?? "unknown"}`,
    );
  }

  const configResult = await fetchGameConfigFromSupabase();
  if (!configResult.config) {
    throw new TickSettlementContextError(
      `[tickSettlement] Config unavailable: ${configResult.partialErrors.join(", ") || "unknown"}`,
    );
  }
  const config = configResult.config;

  // Missing / out-of-range tick tunables throw RangeError (ARC-009).
  const settlementConfig = tickSettlementConfigFromGameConfigRow(
    config.gameConfig as Record<string, unknown>,
    getGameLimits().maxTickRatePerSecond,
  );

  return { config, settlementConfig };
}
