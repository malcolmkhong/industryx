/**
 * src/lib/auth/server/bootstrapService.server.ts
 *
 * SINGLE shared server-side bootstrap service per
 * AUTH_ORCHESTRATOR_REDESIGN_PLAN.md §4. The HTTP layer at
 * `src/app/api/auth/bootstrap/route.ts` is the only caller. Nothing else in
 * the server should attempt to resolve identity, device bindings, or initial
 * game state outside this module.
 *
 * Responsibilities (plan §4 step 8–11):
 *   1. Resolve guest or authenticated identity using the 5 atomic RPCs.
 *   2. Ensure profile + server_game_state exist or return STATE_RECOVERY_REQUIRED.
 *   3. Validate ownership and return bootstrap-ready payload.
 *   4. Map every RPC outcome to a typed `BootstrapResult` discriminated union
 *      (callers map union -> HTTP status per plan §15).
 *
 * Identity rules (plan §4-§13):
 *   - No session  -> guest bootstrap.
 *   - Session     -> authenticated bootstrap; evaluate guest upgrade.
 *   - previousAuthUserId differs from current session user -> sign-out flow.
 *
 * The service returns the canonical server_game_state snapshot with
 * BOOTSTRAP_READY. Guests do not have an authenticated browser session, so
 * returning guest progress cannot depend on the legacy cloud-sync load path.
 */

import { createClient as createServerSupabaseClient } from "@/lib/db/access";
import {
  buildCompleteFullStateForServerRow,
  loadServerGameStateLite,
} from "@/lib/db/game/serverGameState";
import {
  callBootstrapGuest,
  callBootstrapAuthenticated,
  callCreateSignedOutGuestAfterSignout,
  callUpgradeGuestToAuth,
  callResolveConflictKeepAuth,
  callResolveConflictKeepGuest,
  callEnsureProfileAndState,
  rowErrorCode,
  type BootstrapErrorCode,
  type BootstrapGuestRow,
  type BootstrapAuthenticatedRow,
  type CreateSignedOutGuestRow,
  type UpgradeGuestToAuthRow,
  type UpgradePolicy,
} from "@/lib/db/auth/bootstrapRpcs.server";
import type { ServerGameData } from "@/lib/game/shared/types/types";

// ─── Public typed result surface ───────────────────────────────────────

/**
 * Reason for resolving an identity. Server-authoritative so the client can
 * log it without recomputing.
 */
export type BootstrapSource =
  | "deviceId"
  | "auth"
  | "fresh"
  | "sign_out_to_guest";

export interface BootstrapReadyPayload {
  userId: string;
  bindingId: string;
  isGuest: boolean;
  /** True only on first call for a brand-new device + new identity. */
  isNewUser: boolean;
  source: BootstrapSource;
  hasGameState: boolean;
  /** When true, orchestrator must load game state after this response. */
  needsStateLoad: boolean;
  /** Server-owned, canonical-hydrated game state ready for client apply. */
  gameState: ServerGameData;
  /**
   * `state_version` of `gameState`. The client uses it as the first cloud
   * save's CAS base, so that save needs no extra state GET.
   */
  stateVersion: number | null;
  /**
   * Migration 079: when auth-wins-archive-guest policy archived a guest
   * at sign-in, this id points to the recoverable snapshot row in
   * `guest_state_archive`. Optional field; absent when no archive happened.
   */
  archiveReceiptId?: string | null;
  /** Migration 079: same as `archiveReceiptId`. Both flow through to the
   *  HTTP layer so the UI can render a one-time archive banner. */
  archivedGuestId?: string | null;
}

export interface BootstrapConflictPayload {
  reason: "DEVICE_BOUND_TO_OTHER_USER" | "ACCOUNT_PROGRESS_CONFLICT";
  /**
   * For ACCOUNT_PROGRESS_CONFLICT, the surviving auth + archived guest ids
   * are returned so the UI can present a merge-conflict panel.
   */
  survivingUserId?: string | null;
  archivedGuestId?: string | null;
  /** ACCOUNT_PROGRESS_CONFLICT only: what each side holds (null = unknown). */
  authProgress?: ConflictProgressSummary | null;
  guestProgress?: ConflictProgressSummary | null;
}

/** Read-only summary of one side's save, shown on the choice screen. */
export interface ConflictProgressSummary {
  money: number;
  totalMoneyEarned: number;
  buildingsCount: number;
  gameTick: number;
}

export type BootstrapResult =
  | { kind: "ready"; ready: BootstrapReadyPayload }
  | { kind: "conflict"; conflict: BootstrapConflictPayload }
  | { kind: "recovery_required" }
  | { kind: "invalid_request"; reason: string }
  | { kind: "unavailable"; reason: string }
  | { kind: "internal_error"; reason: string };

// ─── Service inputs ────────────────────────────────────────────────────

export interface BootstrapServiceArgs {
  /** Persistent client-generated device id (required). */
  deviceId: string;
  /** Optional fingerprint SHA-256, telemetry-only per plan §4 step 6. */
  fingerprintHash?: string | null;
  /**
   * When the client is transitioning from authenticated -> signed-out, it
   * supplies the previously authenticated user id. Triggers the
   * create_signed_out_guest_after_signout path (plan §6 step 4).
   * Omitted on the regular guest/auth bootstrap flows.
   */
  previousAuthUserId?: string | null;
  /**
   * Migration 079: per-request merge policy forwarded to
   * upgrade_guest_to_auth. Defaults to 'auth_wins_archive_guest'.
   *
   * In production the caller (HTTP layer) should resolve this from the
   * user's `profiles.auth_merge_policy` row before invoking the service.
   * For backward compat we accept any value here and forward it through.
   */
  mergePolicy?: UpgradePolicy;
  /**
   * Explicit player choice from the ACCOUNT_PROGRESS_CONFLICT screen.
   * 'keep_auth' keeps the signed-in account's progress and releases this
   * device's guest binding (migration 105). Only honoured on the
   * authenticated path; the RPC refuses unless the device is really in the
   * conflict shape, so a fresh auth account can never discard guest progress.
   */
  conflictResolution?: ConflictResolution | null;
}

export type ConflictResolution = "keep_auth" | "keep_guest";

// ─── Entry point ───────────────────────────────────────────────────────

export async function runBootstrap(
  args: BootstrapServiceArgs,
): Promise<BootstrapResult> {
  // ── Request validation ───────────────────────────────────────────────
  if (!args.deviceId || args.deviceId.trim().length === 0) {
    return { kind: "invalid_request", reason: "deviceId is required" };
  }

  // ── Resolve current Supabase session (plan §6) ───────────────────────
  const sessionUserId = await resolveSessionUserId();

  // ── Sign-out transition flow (plan §6 step 4) ────────────────────────
  // previousAuthUserId is set ONLY when the client is intentionally signing out.
  // The previous session user should NOT equal the current session user:
  // - No current session + previousAuthUserId -> signed-out, create new guest.
  // - Current session user == previousAuthUserId -> idempotent (treat as auth bootstrap).
  if (args.previousAuthUserId && args.previousAuthUserId !== sessionUserId) {
    return runSignOutToGuest(args.deviceId, args.previousAuthUserId);
  }

  // ── No session -> guest bootstrap ────────────────────────────────────
  if (!sessionUserId) {
    return runGuestBootstrap(args.deviceId, args.fingerprintHash ?? null);
  }

  // ── Authenticated bootstrap (plan §6 returning user) ─────────────────
  return runAuthenticatedBootstrap(sessionUserId, args.deviceId, args);
}

// ─── Path: guest bootstrap ──────────────────────────────────────────────

async function runGuestBootstrap(
  deviceId: string,
  fingerprintHash: string | null,
): Promise<BootstrapResult> {
  const rpc = await callBootstrapGuest({
    deviceId,
    fingerprintHash,
  });

  if (!rpc.ok) return mapRpcError(rpc.errorCode);
  const row = rpc.row;
  const err = rowErrorCode(row);
  if (err) return mapRpcError(err);

  if (
    !row.user_id ||
    !row.binding_id ||
    row.status === "ERROR" ||
    row.is_new_user === null ||
    row.has_game_state === null
  ) {
    return {
      kind: "internal_error",
      reason: "bootstrap_guest returned a malformed row",
    };
  }

  const loaded = await loadBootstrapGameState(row.user_id);
  if (!loaded) {
    return { kind: "recovery_required" };
  }

  return {
    kind: "ready",
    ready: {
      userId: row.user_id,
      bindingId: row.binding_id,
      isGuest: true,
      isNewUser: row.is_new_user,
      source: row.is_new_user ? "fresh" : "deviceId",
      hasGameState: row.has_game_state,
      needsStateLoad: false,
      gameState: loaded.gameState,
      stateVersion: loaded.stateVersion,
    },
  };
}

// ─── Path: authenticated bootstrap (includes upgrade evaluation) ───────

async function runAuthenticatedBootstrap(
  authUserId: string,
  deviceId: string,
  args: BootstrapServiceArgs,
): Promise<BootstrapResult> {
  // 1. Ensure device binding exists (idempotent, no state creation).
  const bindRes = await callBootstrapAuthenticated({
    authUserId,
    deviceId,
  });
  if (!bindRes.ok) return mapRpcError(bindRes.errorCode);

  const bindRow = bindRes.row;
  const bindErr = rowErrorCode(bindRow);
  if (bindErr === "STATE_RECOVERY_REQUIRED") {
    return { kind: "recovery_required" };
  }
  if (bindErr) return mapRpcError(bindErr);
  if (!bindRow.binding_id || bindRow.has_game_state === null) {
    return {
      kind: "internal_error",
      reason: "bootstrap_authenticated returned a malformed row",
    };
  }

  // 1b. Explicit conflict resolution chosen by the player. Runs before
  //     the upgrade so the superseded guest binding is no longer seen.
  let resolvedArchiveReceiptId: string | null = null;
  if (
    args.conflictResolution === "keep_auth" ||
    args.conflictResolution === "keep_guest"
  ) {
    const choice = args.conflictResolution;
    const resolved =
      choice === "keep_auth"
        ? await callResolveConflictKeepAuth({ authUserId, deviceId })
        : await callResolveConflictKeepGuest({ authUserId, deviceId });
    if (!resolved.ok) return mapRpcError(resolved.errorCode);
    const row = resolved.row;
    if (row.status === "OK_KEPT_AUTH" || row.status === "OK_KEPT_GUEST") {
      if ("archive_receipt_id" in row) {
        resolvedArchiveReceiptId = row.archive_receipt_id ?? null;
      }
      console.info(
        "[bootstrap] account progress conflict resolved",
        JSON.stringify({
          choice,
          auth_user_id: authUserId,
          guest_user_id: row.archived_guest_id,
          archive_receipt_id: resolvedArchiveReceiptId,
          device_id: deviceId,
        }),
      );
    } else if (row.status !== "OK_NO_GUEST" && row.status !== "NOT_IN_CONFLICT") {
      // NOT_IN_CONFLICT / OK_NO_GUEST: nothing changed, fall through to the
      // normal upgrade (which moves guest progress to a fresh auth account).
      // Everything else fails closed with the RPC's own error code.
      const code = row.error_code;
      return mapRpcError(
        code && code !== "NOT_IN_CONFLICT" ? code : "INTERNAL_BOOTSTRAP_ERROR",
      );
    }
  }

  // 2. Evaluate upgrade eligibility. Migration 079 controls how an
  //    active_guest binding is resolved against the auth user's existing
  //    progress. The merge policy is forwarded from the caller:
  //      - 'auth_wins_archive_guest' (default): both-have-progress
  //        archives guest progress (recoverable) and returns
  //        status='OK_ARCHIVED_GUEST' with archive_receipt_id.
  //      - 'explicit_conflict': both-have-progress returns CONFLICT
  //        for the user to resolve manually (legacy behavior).
  //    Other outcomes:
  //      - OK_NO_GUEST: no active guest binding; just bind + load.
  //      - OK:          guest moved to auth (no archive needed).
  //      - ERROR:       missing auth user → recovery_required.
  const upgradeRes = await callUpgradeGuestToAuth({
    authUserId,
    deviceId,
    policy: args.mergePolicy,
  });
  if (!upgradeRes.ok) return mapRpcError(upgradeRes.errorCode);
  let upgradeRow = upgradeRes.row;

  // 2b. Automatic merge when the account holds no real progress. The live
  //     upgrade RPC treats ANY existing account state row as progress, so a
  //     Google/GitHub account whose row is an untouched placeholder (money 0
  //     or starting money, nothing built/earned/researched) blocked every
  //     guest from carrying their progress over. The keep_guest RPC re-checks
  //     emptiness under the same row locks and moves the guest's progress
  //     onto the account (the empty row is archived, so this is recoverable).
  //     If the account does have progress, nothing changes and the player
  //     gets the explicit choice screen below.
  //     Fail soft: if the RPC is unavailable (migration 105 not applied yet)
  //     we still return the 409 conflict, never a 500.
  if (isAccountProgressConflict(upgradeRow)) {
    const auto = await callResolveConflictKeepGuest({
      authUserId,
      deviceId,
      onlyIfAuthEmpty: true,
    });
    if (auto.ok && auto.row.status === "OK_KEPT_GUEST") {
      console.info(
        "[bootstrap] empty account received guest progress on sign-in",
        JSON.stringify({
          auth_user_id: authUserId,
          guest_user_id: auto.row.archived_guest_id,
          archive_receipt_id: auto.row.archive_receipt_id,
          device_id: deviceId,
        }),
      );
      // No "previous progress archived" banner here: the replaced row
      // was empty by definition.
      const again = await callUpgradeGuestToAuth({
        authUserId,
        deviceId,
        policy: args.mergePolicy,
      });
      if (!again.ok) return mapRpcError(again.errorCode);
      upgradeRow = again.row;
    } else if (!auto.ok) {
      console.warn(
        "[bootstrap] automatic empty-account merge unavailable; returning conflict",
        auto.message,
      );
    }
  }
  const upgradeErr = rowErrorCode(upgradeRow);

  // EXPLICIT_CONFLICT: surface the 409 (only triggered for opt-in users
  // who set profiles.auth_merge_policy='explicit_conflict'). The default
  // 'auth_wins_archive_guest' policy auto-archives and returns
  // 'OK_ARCHIVED_GUEST' below — never the CONFLICT branch.
  //
  // The live RPC reports conflicts with status AND error_code set to
  // 'ACCOUNT_PROGRESS_CONFLICT' / 'DEVICE_BOUND_TO_OTHER_USER' (the legacy
  // status was 'CONFLICT'). Both must reach the client as a 409 conflict;
  // before this mapping they fell through to rowErrorCode -> 500
  // INTERNAL_BOOTSTRAP_ERROR and the player saw an endless "retry" screen.
  if (isAccountProgressConflict(upgradeRow)) {
    // Both sides really hold progress: the player chooses (keep account /
    // use this device's guest progress). Send a small read-only summary of
    // each side so the choice is informed.
    const [authProgress, guestProgress] = await Promise.all([
      loadProgressSummary(authUserId),
      upgradeRow.archived_guest_id
        ? loadProgressSummary(upgradeRow.archived_guest_id)
        : Promise.resolve(null),
    ]);
    return {
      kind: "conflict",
      conflict: {
        reason: "ACCOUNT_PROGRESS_CONFLICT",
        survivingUserId: upgradeRow.surviving_user_id,
        archivedGuestId: upgradeRow.archived_guest_id,
        authProgress,
        guestProgress,
      },
    };
  }
  if (
    upgradeRow.status === "DEVICE_BOUND_TO_OTHER_USER" ||
    upgradeRow.error_code === "DEVICE_BOUND_TO_OTHER_USER"
  ) {
    return {
      kind: "conflict",
      conflict: {
        reason: "DEVICE_BOUND_TO_OTHER_USER",
        survivingUserId: null,
        archivedGuestId: null,
      },
    };
  }
  if (upgradeErr === "STATE_RECOVERY_REQUIRED") {
    return { kind: "recovery_required" };
  }
  if (upgradeErr) return mapRpcError(upgradeErr);

  // Audit log entry when guest progress was archived. Industry-standard
  // accountability: explicit traceable record of every merge decision.
  if (
    upgradeRow.status === "OK_ARCHIVED_GUEST" &&
    upgradeRow.archived_guest_id
  ) {
    console.info(
      // Live RPC: OK_ARCHIVED_GUEST means the guest's progress row was
      // moved onto the fresh auth account (nothing is archived).
      "[bootstrap] guest progress moved to auth account on sign-in",
      JSON.stringify({
        archived_guest_id: upgradeRow.archived_guest_id,
        auth_user_id: authUserId,
        archive_receipt_id: upgradeRow.archive_receipt_id,
        policy: upgradeRow.policy_applied,
        device_id: deviceId,
      }),
    );
  }

  // 3. Repair check: H6 audit fix — `bindRow.has_game_state` was
  //    captured BEFORE callUpgradeGuestToAuth ran, which moves the
  //    guest's state to the auth user. Using the stale bindRow value
  //    could leave hasGameState=false even after the upgrade succeeded
  //    (e.g. when the auth user originally had no state but the
  //    guest's was promoted into them). The post-upgrade
  //    upgradeRow.has_auth_progress is the authoritative signal.
  //    We also drop the redundant ensure_profile_and_state call: the
  //    upgrade RPC itself has already created a placeholder row when
  //    needed (see migration 074/170/079 — the upgrade path includes
  //    a server_game_state row INSERT).
  const hasGameState = upgradeRow.has_auth_progress === true;

  if (!hasGameState) {
    // H6 audit fix: the only path where hasGameState is false after
    // upgrade is when the auth user genuinely has no row AND no guest
    // was promoted. That means the upgrade RPC did NOT create a row
    // (only happens for the OK_NO_GUEST + no-auth-state branch). The
    // canonical repair is `ensure_profile_and_state` which is what
    // the upgrade contract is supposed to do server-side. If the
    // server-side guarantee is ever loosened, this falls back to
    // recovery_required which is safer than silently shipping an
    // empty gameState.
    const repair = await callEnsureProfileAndState({ userId: authUserId });
    if (!repair.ok) return mapRpcError(repair.errorCode);
    const repairRow = repair.row;
    const repairErr = rowErrorCode(repairRow);
    if (repairErr === "STATE_RECOVERY_REQUIRED") {
      return { kind: "recovery_required" };
    }
    if (repairErr) return mapRpcError(repairErr);
  }

  const loaded = await loadBootstrapGameState(authUserId);
  if (!loaded) {
    return { kind: "recovery_required" };
  }

  // 4. (L3 audit fix): DEVICE_BOUND_TO_OTHER_USER detection. The
  //    upgrade RPC returns OK_NO_GUEST when there is no upgradeable
  //    guest binding on this device. But the RPC can also distinguish:
  //    - "no active_guest binding" → OK_NO_GUEST (legitimate signed-in
  //      user on a fresh device, e.g. the user just signed in on a new
  //      browser tab). Bind + load.
  //    - "this device is bound to a different auth user" → plan §12
  //      conflict. The bindRow returns the binding_id of the OTHER
  //      user's authenticated_association; if that binding exists for
  //      a different user, we surface DEVICE_BOUND_TO_OTHER_USER.
  //    The migration 170 RPC surfaces this via the `error_code` set
  //    by the bootstrap flow (DEVICE_BOUND_TO_OTHER_USER). When the
  //    upgrade returns OK_NO_GUEST but a different auth user already
  //    owns an authenticated_association for this device, we
  //    surface the conflict.
  // NOTE (2026-12-03): the live RPC reports the no-guest case as
  // OK_CREATED / OK_EXISTING, never OK_NO_GUEST, so this check is currently
  // inert. It is deliberately NOT widened: sign-out preserves the previous
  // account's authenticated_association, so enabling it would lock a second
  // account out of a shared browser. Product decision pending.
  if (upgradeRow.status === "OK_NO_GUEST") {
    // L3 audit fix: use the cookie-aware anon client (createClient)
    // which is the per-request client. The service-role client
    // (getDbClient) bypasses the row-level security policies in some
    // Supabase configurations; the anon client respects them. The
    // test mock for createClient now exposes a from() chain (see
    // runBootstrap.test.ts) so this works under vitest.
    const supabase = await createServerSupabaseClient();
    if (supabase) {
      const { data: otherBinding } = await supabase
        .from("device_bindings")
        .select("user_id")
        .eq("device_id", deviceId)
        .eq("binding_type", "authenticated_association")
        .eq("status", "active")
        .neq("user_id", authUserId)
        .maybeSingle();
      if (otherBinding?.user_id) {
        return {
          kind: "conflict",
          conflict: {
            reason: "DEVICE_BOUND_TO_OTHER_USER",
            survivingUserId: otherBinding.user_id,
            archivedGuestId: null,
          },
        };
      }
    }
  }

  return {
    kind: "ready",
    ready: {
      userId: authUserId,
      bindingId: bindRow.binding_id,
      isGuest: false,
      isNewUser: bindRow.is_new_binding === true,
      source: "auth",
      hasGameState,
      needsStateLoad: false,
      gameState: loaded.gameState,
      stateVersion: loaded.stateVersion,
      // Migration 079: surface the archive receipt when auth-wins-archive-guest
      // policy archived a guest at sign-in. UI can render a one-time banner.
      // Explicit keep_guest: the account's replaced progress snapshot id.
      archiveReceiptId:
        resolvedArchiveReceiptId ??
        (upgradeRow.status === "OK_ARCHIVED_GUEST"
          ? upgradeRow.archive_receipt_id
          : null),
      archivedGuestId:
        upgradeRow.status === "OK_ARCHIVED_GUEST"
          ? upgradeRow.archived_guest_id
          : null,
    },
  };
}

// ─── Path: signed-out -> new guest ─────────────────────────────────────

async function runSignOutToGuest(
  deviceId: string,
  previousAuthUserId: string,
): Promise<BootstrapResult> {
  const res = await callCreateSignedOutGuestAfterSignout({
    authUserId: previousAuthUserId,
    deviceId,
  });

  if (!res.ok) return mapRpcError(res.errorCode);
  const row = res.row;
  const err = rowErrorCode(row);
  if (err) return mapRpcError(err);
  if (
    !row.guest_user_id ||
    !row.binding_id ||
    row.status === "ERROR" ||
    row.is_new_guest === null ||
    row.has_game_state === null
  ) {
    return {
      kind: "internal_error",
      reason: "create_signed_out_guest returned a malformed row",
    };
  }

  const loaded = await loadBootstrapGameState(row.guest_user_id);
  if (!loaded) {
    return { kind: "recovery_required" };
  }

  return {
    kind: "ready",
    ready: {
      userId: row.guest_user_id,
      bindingId: row.binding_id,
      isGuest: true,
      // A fresh guest is new except when we reused an existing active binding.
      isNewUser: row.is_new_guest,
      source: "sign_out_to_guest",
      hasGameState: row.has_game_state,
      needsStateLoad: false,
      gameState: loaded.gameState,
      stateVersion: loaded.stateVersion,
    },
  };
}

interface BootstrapGameState {
  gameState: ServerGameData;
  /** `server_game_state.state_version` of the row the state was built from. */
  stateVersion: number | null;
}

async function loadBootstrapGameState(
  userId: string,
): Promise<BootstrapGameState | null> {
  try {
    const stateRow = await loadServerGameStateLite(userId);
    if (!stateRow) return null;
    const gameState = await buildCompleteFullStateForServerRow(stateRow);
    const version = Number(stateRow.state_version);
    return {
      gameState,
      stateVersion: Number.isFinite(version) && version >= 0 ? version : null,
    };
  } catch (error) {
    console.error("[bootstrap] failed to load server game state:", error);
    return null;
  }
}

// ─── Session resolution ────────────────────────────────────────────────

async function resolveSessionUserId(): Promise<string | null> {
  try {
    const supabase = await createServerSupabaseClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return null;
    return data.user.id;
  } catch {
    return null;
  }
}

// ─── Conflict helpers ──────────────────────────────────────────────────

function isAccountProgressConflict(row: UpgradeGuestToAuthRow): boolean {
  return (
    row.status === "CONFLICT" ||
    row.status === "ACCOUNT_PROGRESS_CONFLICT" ||
    row.error_code === "ACCOUNT_PROGRESS_CONFLICT"
  );
}

/**
 * Read-only summary of one side of an ACCOUNT_PROGRESS_CONFLICT for the
 * choice screen. Returns null (screen shows "unknown") on any read error —
 * the summary is informational and must never turn a 409 into a 500.
 */
async function loadProgressSummary(
  userId: string,
): Promise<ConflictProgressSummary | null> {
  try {
    const row = await loadServerGameStateLite(userId);
    if (!row) return null;
    const money = Number(row.money);
    const totalMoneyEarned = Number(row.total_money_earned);
    const buildingsCount = Number(row.buildings_count);
    const gameTick = Number(row.game_tick);
    if (
      ![money, totalMoneyEarned, buildingsCount, gameTick].every(Number.isFinite)
    ) {
      return null;
    }
    return { money, totalMoneyEarned, buildingsCount, gameTick };
  } catch (error) {
    console.warn("[bootstrap] conflict progress summary unavailable:", error);
    return null;
  }
}

// ─── RPC error mapping ─────────────────────────────────────────────────

function mapRpcError(errorCode: BootstrapErrorCode): BootstrapResult {
  switch (errorCode) {
    case "STATE_RECOVERY_REQUIRED":
      return { kind: "recovery_required" };
    case "INVALID_BOOTSTRAP_REQUEST":
      // Should not happen — input validation catches these before RPC.
      return { kind: "invalid_request", reason: errorCode };
    case "BOOTSTRAP_RATE_LIMITED":
      return { kind: "unavailable", reason: "rate_limited" };
    case "BOOTSTRAP_UNAVAILABLE":
      return { kind: "unavailable", reason: "service_unavailable" };
    case "INVALID_SESSION":
    case "DEVICE_BOUND_TO_OTHER_USER":
    case "ACCOUNT_PROGRESS_CONFLICT":
    case "BOOTSTRAP_READY":
    case "INTERNAL_BOOTSTRAP_ERROR":
    default:
      return { kind: "internal_error", reason: errorCode };
  }
}

// ─── Internal row types re-exported for callers (e.g. tests) ───────────

export type {
  BootstrapGuestRow,
  BootstrapAuthenticatedRow,
  CreateSignedOutGuestRow,
  UpgradeGuestToAuthRow,
};
