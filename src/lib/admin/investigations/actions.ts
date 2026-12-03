import { NextResponse } from "next/server";
import type { AdminUser } from "@/lib/auth/admin";
import { logAdminAction, isAdminAuditLogError, adminAuditFailureResponse } from "@/lib/auth/admin-helpers";
import { getDbClient } from '@/lib/db/access';
import { computeMaxPossibleMoney } from "@/lib/game/server-time/serverTickValidator";
import type { ServerGameData } from "@/lib/game/shared/types/types";
import type { GameConfig } from "@/lib/game/config/config";
import { getServerNowISOOrNull } from "@/lib/auth/serverTime";
import { ensureConfigLoaded } from "@/lib/game/config/server/configLoader.server";
import { getBalance } from "@/lib/game/config/balance/balanceConfig";
import { loadInvestigationFullConfig } from "./configLoader";

/**
 * DB-driven starting money (game_config_game → balance.offline.startingMoney).
 * Returns null when config cannot be loaded or the value is invalid.
 */
async function loadStartingMoney(): Promise<number | null> {
  const load = await ensureConfigLoaded();
  if (!load.ok) {
    console.error("[Admin/Investigations] config load failed:", load.error ?? "unknown");
    return null;
  }
  const startingMoney = getBalance().offline.startingMoney;
  return Number.isFinite(startingMoney) && startingMoney >= 0 ? startingMoney : null;
}

/**
 * Validated money cap for an admin reset: server-owned baseline (starting
 * money at tick 0) + maximum earnable over all recorded ticks.
 */
export function computeValidatedMoneyCap(
  gameState: ServerGameData,
  elapsedTicks: number,
  config: GameConfig,
  startingMoney: number,
): number {
  return computeMaxPossibleMoney(gameState, elapsedTicks, config, {
    baselineMoney: startingMoney,
  });
}

interface ResetMoneyBody {
  action: "reset-money";
  userId: string;
}

interface LockAccountBody {
  action: "lock-account";
  userId: string;
  reason: string;
}

export type InvestigationActionBody = ResetMoneyBody | LockAccountBody;

function isInvestigationActionBody(
  body: unknown,
): body is InvestigationActionBody {
  if (!body || typeof body !== "object") return false;
  const record = body as Record<string, unknown>;
  return (
    typeof record.action === "string" &&
    typeof record.userId === "string" &&
    (record.action === "reset-money" || record.action === "lock-account")
  );
}

export function handleInvestigationAction(
  admin: AdminUser,
  body: unknown,
): NextResponse | Promise<NextResponse> {
  if (!isInvestigationActionBody(body)) {
    return NextResponse.json(
      { error: "Missing required fields: action, userId" },
      { status: 400 },
    );
  }

  const supabase = getDbClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Service temporarily unavailable" },
      { status: 503 },
    );
  }

  if (body.action === "reset-money") {
    return resetMoney(admin, body.userId);
  }

  return lockAccount(admin, body);
}

async function resetMoney(
  admin: AdminUser,
  userId: string,
): Promise<NextResponse> {
  const supabase = getDbClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Service temporarily unavailable" },
      { status: 503 },
    );
  }

  try {
    const { data: serverState, error: stateError } = await supabase
      .from("server_game_state")
      .select("money, full_state, game_tick, state_version")
      .eq("user_id", userId)
      .single();

    if (stateError || !serverState) {
      return NextResponse.json(
        {
          error: "No server game state found for this user",
          code: "NO_SERVER_STATE",
        },
        { status: 404 },
      );
    }

    // Fail closed on corrupt server state — never substitute defaults.
    const gameState = serverState.full_state as ServerGameData;
    const currentMoney = Number(gameState?.money);
    const elapsedTicks = Number(serverState.game_tick);
    const stateVersion = Number(serverState.state_version);
    if (
      !Number.isFinite(currentMoney) ||
      !Number.isInteger(elapsedTicks) || elapsedTicks < 0 ||
      !Number.isInteger(stateVersion) || stateVersion < 0
    ) {
      console.error("[Admin/Investigations] Invalid server state for money reset", {
        userId,
        money: gameState?.money,
        game_tick: serverState.game_tick,
        state_version: serverState.state_version,
      });
      return NextResponse.json(
        { error: "Invalid server game state", code: "INVALID_SERVER_STATE" },
        { status: 503 },
      );
    }

    const config = await loadInvestigationFullConfig();
    if (!config) {
      return NextResponse.json(
        { error: "Game config unavailable - cannot compute max money" },
        { status: 503 },
      );
    }

    // The validated amount is anchored on a server-owned baseline — the
    // configured starting money at tick 0 — plus the most the player could
    // have earned over all recorded ticks. Never anchored on the money under
    // test (SERVER_TIME_AUDIT T7), so a reset CAN lower inflated money.
    const startingMoney = await loadStartingMoney();
    if (startingMoney === null) {
      return NextResponse.json(
        { error: "Game config unavailable - cannot compute max money", code: "CONFIG_UNAVAILABLE" },
        { status: 503 },
      );
    }
    const maxMoney = computeValidatedMoneyCap(gameState, elapsedTicks, config, startingMoney);
    const resetMoneyValue = Math.min(currentMoney, maxMoney);
    const wasOverMax = currentMoney > maxMoney;

    const nowIso = await getServerNowISOOrNull(supabase);
    if (!nowIso) {
      return NextResponse.json(
        { error: "Server time unavailable", code: "SERVER_TIME_UNAVAILABLE" },
        { status: 503 },
      );
    }

    const updatedFullState = {
      ...gameState,
      money: resetMoneyValue,
    };

    // Optimistic lock: a concurrent tick/action write between the read and
    // this update makes the reset retry instead of clobbering newer state.
    const { data: updatedRow, error: updateError } = await supabase
      .from("server_game_state")
      .update({
        money: resetMoneyValue,
        full_state: updatedFullState,
        state_version: stateVersion + 1,
      })
      .eq("user_id", userId)
      .eq("state_version", stateVersion)
      .select("state_version")
      .maybeSingle();

    if (updateError) {
      console.error(
        "[Admin/Investigations] Failed to update server_game_state:",
        updateError.message,
      );
      return NextResponse.json(
        { error: "Failed to update game state", code: "UPDATE_FAILED" },
        { status: 500 },
      );
    }
    if (!updatedRow) {
      return NextResponse.json(
        { error: "Game state changed during reset — retry", code: "STATE_VERSION_CONFLICT" },
        { status: 409 },
      );
    }

    const { error: logError } = await supabase.from("player_actions").insert({
      user_id: userId,
      action_type: "admin_money_reset",
      payload: {
        previous_money: currentMoney,
        reset_money: resetMoneyValue,
        max_possible_money: maxMoney,
        starting_money: startingMoney,
        was_over_max: wasOverMax,
        admin_id: admin.id,
        admin_email: admin.email,
      },
      game_tick: elapsedTicks,
      created_at: nowIso,
    });

    if (logError) {
      console.error(
        "[Admin/Investigations] Failed to log admin_money_reset:",
        logError.message,
      );
      // Mutation applied but player-facing audit row missing: do not
      // report success.
      return NextResponse.json(
        {
          success: false,
          error: "Audit log write failed — action not confirmed",
          code: "ADMIN_AUDIT_LOG_FAILED",
          actionType: "admin_money_reset",
        },
        { status: 500 },
      );
    }

    await logAdminAction({
      adminId: admin.id,
      actionType: "admin_money_reset",
      targetUserId: userId,
      details: {
        previous_money: currentMoney,
        reset_money: resetMoneyValue,
        max_possible_money: maxMoney,
        starting_money: startingMoney,
        was_over_max: wasOverMax,
      },
    });

    return NextResponse.json({
      success: true,
      action: "reset-money",
      userId,
      previousMoney: currentMoney,
      resetMoney: resetMoneyValue,
      maxPossibleMoney: maxMoney,
      wasOverMax,
    });
  } catch (err) {
    if (isAdminAuditLogError(err)) return adminAuditFailureResponse(err);
    console.error("[Admin/Investigations] Error in reset-money:", err);
    return NextResponse.json(
      {
        error: "Internal Server Error",
        message: "Failed to reset money",
      },
      { status: 500 },
    );
  }
}

async function lockAccount(
  admin: AdminUser,
  body: LockAccountBody,
): Promise<NextResponse> {
  if (!body.reason || typeof body.reason !== "string") {
    return NextResponse.json(
      { error: "Missing required field: reason" },
      { status: 400 },
    );
  }

  const supabase = getDbClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Service temporarily unavailable" },
      { status: 503 },
    );
  }

  try {
    const { error: rpcError } = await supabase.rpc("lock_cheater_account", {
      p_user_id: body.userId,
      p_reason: body.reason,
    });

    if (rpcError) {
      console.error(
        "[Admin/Investigations] Failed to lock account:",
        rpcError.message,
      );
      return NextResponse.json(
        {
          error: "Failed to lock account",
          message: "Account lock could not be applied",
        },
        { status: 500 },
      );
    }

    await logAdminAction({
      adminId: admin.id,
      actionType: "lock_account",
      targetUserId: body.userId,
      details: { reason: body.reason },
    });

    return NextResponse.json({
      success: true,
      action: "lock-account",
      userId: body.userId,
      reason: body.reason,
    });
  } catch (err) {
    if (isAdminAuditLogError(err)) return adminAuditFailureResponse(err);
    console.error("[Admin/Investigations] Error in lock-account:", err);
    return NextResponse.json(
      {
        error: "Internal Server Error",
        message: "Failed to lock account",
      },
      { status: 500 },
    );
  }
}
