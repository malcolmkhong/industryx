import { NextResponse } from "next/server";
import type { GameState } from "@/lib/game/shared/types/types";
import { dispatchAction } from "./handlers/actionHandlers";
import { finalizeActionResponse } from "./correctedStateResponse";
import { persistCorrectedActionState } from "./shared/correctedStatePersistence";
import { withActionQuestProgress } from "./shared/actionQuestProgress";
import { applyElapsedServerTime } from "./shared/elapsedTickPersistence";
import { loadActionContext } from "./shared/loadActionContext";
import type { ActionType } from "./shared/actionTypes";

/**
 * Top-level command dispatcher for `/api/game/actions/*` routes.
 *
 * Pipeline:
 * 1. Load auth + payload + server state (`loadActionContext`)
 * 2. Apply any elapsed tick time since the last server snapshot
 * 3. Reject duplicate requestIds (replay-attack guard)
 * 4. Dispatch the action (handlers do server-side validation)
 * 5. Persist corrected state and produce public corrected state
 * 6. Hand off to `finalizeActionResponse` for audit + response shape
 */
export async function runActionCommand(
  request: Request,
  forcedAction?: ActionType,
) {
  const startedAt = Date.now();
  const contextResult = await loadActionContext(request, forcedAction);
  if (!contextResult.ok) return contextResult.response;

  const { action, authUserId, config, payload, requestId, serverState } =
    contextResult.context;

  // Credits the full elapsed gap (up to the offline catch-up cap) before
  // the action, so action-before-offline ordering loses no time (T10).

  const elapsedResult = await applyElapsedServerTime(serverState, authUserId);
  if (!elapsedResult.ok) return elapsedResult.response;
  const { activeServerState } = elapsedResult;

  const gameState = (activeServerState.full_state ?? {}) as Partial<GameState>;
  const serverGameTick = Number(activeServerState.game_tick);
  const serverMoney = Number(activeServerState.money);
  const actionHistory: string[] = Array.isArray(
    (activeServerState.full_state as Record<string, unknown>)?._action_history,
  )
    ? ((activeServerState.full_state as Record<string, unknown>)
        ._action_history as string[])
    : [];

  const settledStateVersion = Number(activeServerState.state_version);

  if (requestId !== undefined && requestId !== null) {
    if (actionHistory.includes(requestId)) {
      return NextResponse.json(
        {
          valid: false,
          error: "Duplicate request — possible replay attack",
          code: "REPLAY_DETECTED",
          stateVersion: settledStateVersion,
        },
        { status: 409 },
      );
    }
  }

  // SERVER_TIME_AUDIT T9: handlers that CAS on their own (set_game_speed)
  // MUST see the post-settlement row — the settlement write above bumped
  // state_version, so the pre-settlement `serverState` is always stale.
  // Quest progress for the action is server-owned: the event is applied
  // to the handler's correctedState before it is persisted.
  const result = withActionQuestProgress(
    action,
    payload,
    gameState,
    await dispatchAction({
      action,
      payload,
      gameState,
      config,
      // `settled_at` lets set_game_speed rebase the sub-tick remainder
      // onto the new speed (item 11).
      serverState: { ...activeServerState, settled_at: elapsedResult.serverNow },
      userId: authUserId,
    }),
  );

  const persistResult = await persistCorrectedActionState({
    action,
    actionHistory,
    activeServerState,
    requestId,
    result,
    userId: authUserId,
  });
  if (!persistResult.ok) return persistResult.response;

  const { appliedCorrectedState, responseCorrectedState } = persistResult;

  // Post-commit side effects (e.g. daily-reward analytics) run only after
  // the corrected state was actually written by the CAS save above —
  // never on a rejected action or a failed/lost save. Non-blocking.
  const { afterCommit, ...publicResult } = result;
  if (afterCommit && result.valid && persistResult.stateVersion !== undefined) {
    void afterCommit().catch((err: unknown) => {
      console.error("[ActionAPI] post-commit effect failed (non-blocking):", err);
    });
  }

  // Top-level `stateVersion` = row version after this request's last
  // write (corrected-state persist, the handler's own CAS, or just the
  // elapsed settlement). Clients use it as the next CAS base.
  const stateVersion =
    persistResult.stateVersion ?? result.stateVersion ?? settledStateVersion;

  return finalizeActionResponse({
    result: { ...publicResult, stateVersion },
    appliedCorrectedState,
    responseCorrectedState,
    serverGameTick,
    serverMoney,
    action,
    payload,
    authUserId,
    startedAt,
  });
}
