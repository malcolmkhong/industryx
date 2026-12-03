import { saveServerGameStateOptimistic } from "@/lib/db/game/serverGameState";
import { asFullState, stripUIFields } from "@/lib/db/game/serverGameStatePayload";
import type { Json } from "@/lib/db/types";
import type { ActionResponse } from "../shared/actionTypes";

const ALLOWED_GAME_SPEEDS: readonly number[] = [1, 2, 5, 10];

/**
 * Server row fields the speed handler reads. MUST be the POST-settlement
 * row (`activeServerState` from `applyElapsedServerTime`): elapsed time
 * at the old speed is settled first and its write bumps `state_version`,
 * so CAS-ing on the pre-settlement version always loses (SERVER_TIME_AUDIT
 * T9). `full_state` is optional only because older callers/tests pass the
 * bare version.
 *
 * `game_speed`, `last_tick_at` and `settled_at` (the now_iso() instant the
 * settlement ran at) are needed to rebase the unsettled sub-tick
 * remainder onto the new speed (item 11). When the row carries a cursor
 * and the speed actually changes, all three are required (fail closed).
 */
export interface SpeedHandlerServerState {
  state_version: number;
  full_state?: Json | null;
  game_speed?: unknown;
  last_tick_at?: string | null;
  settled_at?: string | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type CursorRebase =
  | { ok: true; lastTickAt: string | null }
  | { ok: false; error: string };

/**
 * Item 11: elapsed time is settled at the OLD speed before the switch, but
 * settlement only converts whole ticks — the sub-tick remainder
 * (`settled_at - last_tick_at`, always < one tick at the old speed) stays
 * behind the cursor. Left alone, the next settlement would convert it at
 * the NEW speed (e.g. 0.9 s of 1x time counted as 9 ticks at 10x).
 *
 * Rebase the cursor so the remainder is worth exactly the same fraction of
 * a tick at the new speed:  remainder' = remainder × old / new,
 * cursor' = settled_at − remainder'. No time is lost or double counted.
 * Rounded toward LESS credit (cursor later) to the whole millisecond.
 *
 * Returns `lastTickAt: null` when no rebase is needed (no cursor yet, or
 * same speed).
 */
export function rebaseTickCursorForSpeedChange(
  serverState: SpeedHandlerServerState,
  newSpeed: number,
): CursorRebase {
  const cursor = serverState.last_tick_at;
  if (typeof cursor !== "string" || cursor.length === 0) {
    return { ok: true, lastTickAt: null }; // not initialized: nothing owed
  }
  const oldSpeed = Number(serverState.game_speed);
  if (!ALLOWED_GAME_SPEEDS.includes(oldSpeed)) {
    return { ok: false, error: "Invalid current game speed in server state" };
  }
  if (oldSpeed === newSpeed) return { ok: true, lastTickAt: null };

  const cursorMs = Date.parse(cursor);
  const settledMs =
    typeof serverState.settled_at === "string" ? Date.parse(serverState.settled_at) : Number.NaN;
  if (!Number.isFinite(cursorMs) || !Number.isFinite(settledMs)) {
    return { ok: false, error: "Server tick cursor unavailable — retry" };
  }

  const remainderMs = Math.max(0, settledMs - cursorMs);
  const rebasedRemainderMs = Math.floor((remainderMs * oldSpeed) / newSpeed);
  const nextCursorMs = settledMs - rebasedRemainderMs;
  return { ok: true, lastTickAt: new Date(nextCursorMs).toISOString() };
}

export async function handleSetGameSpeed(
  payload: Record<string, unknown>,
  serverState: SpeedHandlerServerState,
  userId: string,
): Promise<ActionResponse> {
  const speed = payload.speed as number;

  if (typeof speed !== "number" || !ALLOWED_GAME_SPEEDS.includes(speed)) {
    return {
      valid: false,
      error: `Invalid game speed: ${speed}. Allowed: ${ALLOWED_GAME_SPEEDS.join(", ")}`,
    };
  }

  const currentVersion = Number(serverState.state_version);
  if (!Number.isInteger(currentVersion) || currentVersion < 0) {
    console.error(
      "[ActionAPI] Invalid state_version for set_game_speed:",
      serverState.state_version,
    );
    return {
      valid: false,
      error: "Invalid server state version",
    };
  }

  const rebase = rebaseTickCursorForSpeedChange(serverState, speed);
  if (!rebase.ok) {
    console.error("[ActionAPI] set_game_speed cursor rebase failed:", rebase.error);
    return { valid: false, error: rebase.error };
  }

  // Keep full_state.gameSpeed consistent with the game_speed column
  // (validators read full_state.gameSpeed). Only written when the row's
  // full_state is available; the column remains the authority.
  const fullStatePatch = isPlainObject(serverState.full_state)
    ? {
        full_state: asFullState(
          stripUIFields({ ...serverState.full_state, gameSpeed: speed }),
        ),
      }
    : {};

  // V-020 (PR-BP-3): await CAS and surface failure.
  let persisted: unknown;
  try {
    persisted = await saveServerGameStateOptimistic(userId, currentVersion, {
      ...fullStatePatch,
      game_speed: speed,
      ...(rebase.lastTickAt ? { last_tick_at: rebase.lastTickAt } : {}),
      state_version: currentVersion + 1,
    });
  } catch (err) {
    console.error("[ActionAPI] Failed to persist game_speed:", err);
    return {
      valid: false,
      error: "Server failed to persist game speed — retry",
    };
  }
  if (!persisted) {
    // The CAS lost — return a typed retry signal so the client knows
    // to refetch state and try again rather than treat this as success.
    return {
      valid: false,
      error: "Game speed CAS lost — refetch and retry",
      code: "STATE_VERSION_CONFLICT",
    };
  }

  // The CAS matched currentVersion and wrote currentVersion + 1.
  return { valid: true, stateVersion: currentVersion + 1 };
}
