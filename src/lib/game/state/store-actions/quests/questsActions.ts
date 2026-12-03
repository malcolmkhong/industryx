// ============================================
// Quest Actions Factory
// ============================================
import { generateId } from "../../../shared/utils/generateId";
import { soundEngine } from "../../../audio/soundEngine";
import { applyQuestProgress } from "../../../progression/quests/questProgressRules";
import type { SetFn, GetFn } from "../_actionTypes";

export function createQuestActions(set: SetFn, get: GetFn) {
  return {
    claimQuestReward: async (questId: string) => {
      const state = get();
      const quest = state.quests.find((q) => q.id === questId);
      if (!quest || !quest.completed || quest.claimed) return;

      // Phase 6: server-authoritative quest claim. Server reads the reward
      // from state.quests (immune to client tampering), applies it, and
      // marks the quest as claimed. Client applies server-returned state.
      const validation = await import("../../../actions/client/actionValidator").then((m) =>
        m.validateActionWithServer("claim_quest", { questId }, generateId()),
      );
      if (!validation.approved) {
        soundEngine.play("error", "events");
        get().addNotification(
          "error",
          validation.error ?? "Quest claim rejected by server",
        );
        return;
      }

      const corrected = validation.correctedState;
      if (
        !corrected ||
        typeof corrected.money !== "number" ||
        typeof corrected.totalMoneyEarned !== "number" ||
        typeof corrected.researchPoints !== "number" ||
        !corrected.quests ||
        !corrected.prestigeState
      ) {
        soundEngine.play("error", "events");
        get().addNotification(
          "error",
          "Quest reward could not be confirmed by server. Please retry.",
        );
        return;
      }

      set({
        money: corrected.money,
        totalMoneyEarned: corrected.totalMoneyEarned,
        researchPoints: corrected.researchPoints,
        prestigeState: corrected.prestigeState,
        quests: corrected.quests as typeof state.quests,
      });
      soundEngine.play("moneyEarned", "events");
      get().addNotification("success", `Claimed quest reward: ${quest.name}!`);
    },

    /**
     * Local, display-only quest prediction. Quest progress is
     * server-authoritative: the server tick (reach / earn / produce) and
     * the server action pipeline (build, sell, research, transport,
     * worker, contract, prestige) apply the same rules
     * (`progression/quests/questProgressRules.ts`) and every server
     * response replaces `quests` via applyServerState — server wins.
     * Store actions no longer call this after a server action (the
     * response already carries the server-progressed quests; predicting
     * on top of it would double count).
     */
    updateQuestProgress: (type: string, amount: number, targetId?: string) => {
      const state = get();
      set({
        quests: applyQuestProgress(state.quests, type, amount, targetId, {
          powerEfficiency: state.powerGrid.efficiency,
          totalMoneyEarned: state.totalMoneyEarned,
        }),
      });
    },

    setTrackedQuest: (id: string | null) => {
      set({ trackedQuest: id });
    },
  };
}
