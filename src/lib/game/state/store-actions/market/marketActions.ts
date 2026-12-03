import type { ResourceType } from "../../../shared/types/types";
import { RESOURCE_META } from "../../../config/configCache";
import { getGlobalPrice } from "../../../shared/utils/gameMath";

import { generateId } from "../../../shared/utils/generateId";
import { formatNumber } from "../../../shared/utils/formatNumber";
import { soundEngine } from "../../../audio/soundEngine";
import type { SetFn, GetFn } from "../_actionTypes";
import { friendlyTradeError } from "./friendlyTradeError";
import { notifyTradeImpactIfMoved } from "./notifyTradeImpact";

export function createMarketActions(set: SetFn, get: GetFn) {
  return {
    sellResource: async (resource: ResourceType, amount: number) => {
      const state = get();
      if (state.resources[resource] < amount) {
        soundEngine.play("error", "ui");
        get().addNotification("error", "Not enough resources!");
        return;
      }

      // Capture the local price pre-call so notifyTradeImpactIfMoved can
      // compare later. Use the server-authoritative market price computed
      // below if validation succeeds.
      const localPrice = getGlobalPrice(state, resource);

      // Report trade to global market pressure pool (best-effort, fire-and-forget)
      fetch("/api/market/pressure/record", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resource, type: "sell", amount }),
      }).catch((err) =>
        console.warn("[Market] sellResource pressure report failed:", err),
      );

      // Phase 6: server-authoritative sell. Server prices from the live
      // global market (market_state), never the player's saved
      // full_state.market or this client (immune to tampering), computes revenue with
      // server-side sellMultiplier, validates resource affordability,
      // and returns authoritative post-sell state.
      const validation = await import("../../../actions/client/actionValidator").then((m) =>
        m.validateActionWithServer("sell", { resource, amount }, generateId()),
      );
      if (!validation.approved) {
        soundEngine.play("error", "ui");
        // Log server-side technical error for debugging
        console.error(`[sellResource] server rejected: ${validation.error}`);
        // Show user-friendly message (no internal leak)
        get().addNotification("error", friendlyTradeError(validation.error));
        return;
      }

      const corrected = validation.correctedState;
      if (
        !corrected ||
        typeof corrected.money !== "number" ||
        typeof corrected.totalMoneyEarned !== "number" ||
        !corrected.resources
      ) {
        soundEngine.play("error", "ui");
        get().addNotification(
          "error",
          "Sell could not be confirmed by server. Please retry.",
        );
        return;
      }
      const serverMoney = corrected.money;
      const serverTotalEarned = corrected.totalMoneyEarned;
      const serverResources = corrected.resources as Record<string, number>;
      const serverSoldStats = (
        corrected.stats as { totalResourcesSold?: Record<string, number> } | undefined
      )?.totalResourcesSold;
      if (!serverSoldStats) {
        soundEngine.play("error", "ui");
        get().addNotification(
          "error",
          "Sell stats could not be confirmed by server. Please retry.",
        );
        return;
      }

      set({
        resources: serverResources,
        money: serverMoney,
        totalMoneyEarned: serverTotalEarned,
        stats: {
          ...(state.stats ?? {
            totalResourcesProduced: {} as Record<string, number>,
            totalResourcesSold: {} as Record<string, number>,
            peakEfficiency: 0,
            factoriesBuilt: 0,
            transportLinesBuilt: 0,
            researchCompleted: 0,
            contractsCompleted: 0,
            playTime: 0,
          }),
          totalResourcesSold: serverSoldStats,
        },
      });
      soundEngine.play("moneyEarned", "production");
      // Effective price per unit (for the notification + impact-check)
      const effectivePrice =
        serverMoney - state.money > 0 && amount > 0
          ? (serverMoney - state.money) / amount
          : localPrice;
      get().addNotification(
        "success",
        `Sold ${formatNumber(amount)} ${RESOURCE_META[resource].name} for $${formatNumber(serverMoney - state.money)}`,
      );
      // Quest progress is applied by the server for this action and arrives in the response (applyServerState).
      // Phase 3 F5: schedule delayed price-impact check.
      notifyTradeImpactIfMoved(resource, effectivePrice);
    },

    buyResource: async (resource: ResourceType, amount: number) => {
      const state = get();
      const globalPrice = getGlobalPrice(state, resource);
      if (globalPrice <= 0) return;

      // Report trade to global market pressure pool
      fetch("/api/market/pressure/record", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resource, type: "buy", amount }),
      }).catch((err) =>
        console.warn("[Market] buyResource pressure report failed:", err),
      );

      // Phase 6: server-authoritative buy. Server prices from the live
      // global market (market_state), not the player's saved full_state.market,
      // computes cost with markup, validates affordability
      // AND storage capacity, and returns authoritative post-buy state.
      const validation = await import("../../../actions/client/actionValidator").then((m) =>
        m.validateActionWithServer("buy", { resource, amount }, generateId()),
      );
      if (!validation.approved) {
        soundEngine.play("error", "ui");
        // Log server-side technical error for debugging
        console.error(`[buyResource] server rejected: ${validation.error}`);
        // Show user-friendly message (no internal leak)
        get().addNotification("error", friendlyTradeError(validation.error));
        return;
      }

      const corrected = validation.correctedState;
      if (
        !corrected ||
        typeof corrected.money !== "number" ||
        !corrected.resources
      ) {
        soundEngine.play("error", "ui");
        get().addNotification(
          "error",
          "Purchase could not be confirmed by server. Please retry.",
        );
        return;
      }
      const serverMoney = corrected.money;
      const serverResources = corrected.resources as Record<string, number>;

      set({
        resources: serverResources,
        money: serverMoney,
      });
      const effectiveCost = state.money - serverMoney;
      get().addNotification(
        "info",
        `Bought ${formatNumber(amount)} ${RESOURCE_META[resource].name} for $${formatNumber(effectiveCost)}`,
      );
      // Phase 3 F5: schedule delayed price-impact check.
      const buyPrice = effectiveCost / amount;
      notifyTradeImpactIfMoved(resource, buyPrice);
    },

    toggleAutoSell: (resource: ResourceType) => {
      const state = get();
      const current = state.autoSellResources;
      if (current.includes(resource)) {
        set({ autoSellResources: current.filter((r) => r !== resource) });
      } else {
        set({ autoSellResources: [...current, resource] });
      }
    },

    // P2-13 (BUILDING_PRODUCTION_AUDIT §10.6 P2, 2026-07-16):
    // Store response adapter for the legacy trade-execute response shape.
    // The panel previously called `useGameStore.setState({ resources: ... })`
    // directly, bypassing the action boundary (STO-003). This action
    // applies the server-authoritative resources and the server-owned
    // tradesCompleted counter. Components call this action instead of
    // touching setState directly.
    // Server-owned stat: /api/market/trades/execute increments
    // `full_state.stats.tradesCompleted` atomically with the trade and
    // returns the new value. The client never counts locally; if the
    // response lacks a valid value, the current counter is kept as-is.
    applyTradeResources: (
      updatedResources: Record<string, number>,
      serverTradesCompleted?: number,
    ) => {
      const state = get();
      const currentTradesCompleted = state.stats?.tradesCompleted ?? 0;
      const tradesCompleted =
        typeof serverTradesCompleted === 'number' &&
        Number.isInteger(serverTradesCompleted) &&
        serverTradesCompleted >= 0
          ? serverTradesCompleted
          : currentTradesCompleted;
      set({
        resources: updatedResources,
        stats: {
          ...(state.stats ?? {
            totalResourcesProduced: {},
            totalResourcesSold: {},
            peakEfficiency: 0,
            factoriesBuilt: 0,
            transportLinesBuilt: 0,
            researchCompleted: 0,
            contractsCompleted: 0,
            playTime: 0,
          }),
          tradesCompleted,
        },
      });
    },
  };
}
