/**
 * Guest -> Google/GitHub account merge through the canonical bootstrap
 * service (`runBootstrap`, authenticated path).
 *
 * The merge has no provider-specific code: Google and GitHub sessions both
 * arrive as an authenticated Supabase user id, so every case below covers
 * both providers.
 *
 * RPC rows mirror the LIVE definitions verified on 2026-12-03:
 *   upgrade_guest_to_auth -> OK_CREATED | OK_EXISTING | OK_ARCHIVED_GUEST
 *                            | ACCOUNT_PROGRESS_CONFLICT
 *                            | DEVICE_BOUND_TO_OTHER_USER | RETRYABLE_FAILURE
 *   resolve_account_progress_conflict_keep_auth / _keep_guest (migration 105)
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => ({
  /** Per-function FIFO of responses; the last one repeats. */
  queues: new Map<string, Array<{ data: unknown; error: unknown }>>(),
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
}));

const session = vi.hoisted(() => ({ userId: null as string | null }));
const stateRows = vi.hoisted(() => new Map<string, Record<string, unknown>>());

function queue(fn: string, ...rows: Array<Record<string, unknown> | Error>) {
  rpc.queues.set(
    fn,
    rows.map((row) =>
      row instanceof Error
        ? { data: null, error: { message: row.message } }
        : { data: [row], error: null },
    ),
  );
}

vi.mock("@/lib/db/access", () => {
  const client = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpc.calls.push({ fn, args });
      const q = rpc.queues.get(fn);
      if (!q || q.length === 0) {
        return Promise.resolve({
          data: null,
          error: { message: `function ${fn} does not exist` },
        });
      }
      const next = q.length > 1 ? q.shift()! : q[0];
      return Promise.resolve(next);
    },
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            eq: () => ({
              neq: () => ({
                maybeSingle: () => Promise.resolve({ data: null, error: null }),
              }),
            }),
          }),
        }),
      }),
    }),
  };
  return {
    getDbClient: () => client,
    requireDbClient: () => client,
    isDbClientConfigured: () => true,
    isSupabaseConfigured: () => true,
    createClient: async () => ({
      auth: {
        getUser: async () => ({
          data: { user: session.userId ? { id: session.userId } : null },
          error: null,
        }),
      },
      from: client.from,
    }),
  };
});

vi.mock("@/lib/db/game/serverGameState", () => ({
  loadServerGameStateLite: vi.fn(async (userId: string) => {
    const row = stateRows.get(userId);
    if (row instanceof Error) throw row;
    return row ?? null;
  }),
  buildCompleteFullStateForServerRow: vi.fn(async (row: Record<string, unknown>) => ({
    money: Number(row.money),
    totalMoneyEarned: Number(row.total_money_earned),
    gameTick: Number(row.game_tick),
    buildings: row.buildings ?? [],
  })),
}));

const AUTH = "11111111-1111-4111-8111-111111111111";
const GUEST = "22222222-2222-4222-8222-222222222222";
const DEVICE = "device-merge-0001";

function stateRow(overrides: Record<string, unknown> = {}) {
  return {
    full_state: {},
    money: 2000,
    total_money_earned: 0,
    research_points: 0,
    buildings: [],
    buildings_count: 0,
    completed_research: [],
    resources: {},
    workers: [],
    game_tick: 0,
    game_speed: 1,
    state_hash: "h",
    state_version: 1,
    last_tick_at: null,
    last_saved_at: null,
    cheat_flag_count: 0,
    ...overrides,
  };
}

const bindOk = {
  status: "OK_EXISTING",
  binding_id: "binding-auth",
  is_new_binding: false,
  has_profile: true,
  has_game_state: true,
  error_code: null,
};

function upgradeRow(status: string, overrides: Record<string, unknown> = {}) {
  const isError =
    status === "ACCOUNT_PROGRESS_CONFLICT" ||
    status === "DEVICE_BOUND_TO_OTHER_USER" ||
    status === "STATE_RECOVERY_REQUIRED";
  return {
    status,
    surviving_user_id: AUTH,
    archived_guest_id: null,
    has_auth_progress: true,
    has_guest_progress: false,
    bindings_preserved: 1,
    archive_receipt_id: null,
    policy_applied: "auth_wins_archive_guest",
    error_code: isError ? status : null,
    ...overrides,
  };
}

const conflictRow = () =>
  upgradeRow("ACCOUNT_PROGRESS_CONFLICT", {
    archived_guest_id: GUEST,
    has_guest_progress: true,
    bindings_preserved: 0,
  });

async function run(extra: Record<string, unknown> = {}) {
  vi.resetModules();
  const { runBootstrap } = await import("@/lib/auth/server/bootstrapService.server");
  return runBootstrap({ deviceId: DEVICE, ...extra });
}

function callsTo(fn: string) {
  return rpc.calls.filter((c) => c.fn === fn);
}

beforeEach(() => {
  rpc.queues.clear();
  rpc.calls.length = 0;
  stateRows.clear();
  session.userId = AUTH;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe.each(["google", "github"])("guest -> %s account merge", () => {
  it("fresh account (no save) receives the guest progress automatically", async () => {
    queue("bootstrap_authenticated", { ...bindOk, has_game_state: false });
    // Live RPC: OK_ARCHIVED_GUEST = guest row MOVED onto the fresh account.
    queue(
      "upgrade_guest_to_auth",
      upgradeRow("OK_ARCHIVED_GUEST", { archived_guest_id: GUEST }),
    );
    stateRows.set(AUTH, stateRow({ money: 16_162, buildings_count: 14, game_tick: 49_618 }));

    const r = await run();
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.ready.userId).toBe(AUTH);
    expect(r.ready.isGuest).toBe(false);
    expect(r.ready.gameState.money).toBe(16_162);
    // No conflict resolution RPC is involved on this path.
    expect(callsTo("resolve_account_progress_conflict_keep_guest")).toHaveLength(0);
  });

  it("account whose save is empty: guest progress moves automatically, no conflict screen", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("upgrade_guest_to_auth", conflictRow(), upgradeRow("OK_EXISTING"));
    queue("resolve_account_progress_conflict_keep_guest", {
      status: "OK_KEPT_GUEST",
      archived_guest_id: GUEST,
      binding_id: "binding-auth",
      archive_receipt_id: "archive-empty-row",
      error_code: null,
    });
    stateRows.set(AUTH, stateRow({ money: 16_162, buildings_count: 14 }));

    const r = await run();
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.ready.gameState.money).toBe(16_162);
    // The emptiness rule is enforced by the RPC under row locks.
    const auto = callsTo("resolve_account_progress_conflict_keep_guest");
    expect(auto).toHaveLength(1);
    expect(auto[0].args).toEqual({
      p_auth_user_id: AUTH,
      p_device_id: DEVICE,
      p_only_if_auth_empty: true,
    });
    // Upgrade re-evaluated after the move; no "archived" banner for an empty row.
    expect(callsTo("upgrade_guest_to_auth")).toHaveLength(2);
    expect(r.ready.archiveReceiptId).toBeNull();
  });

  it("both sides have real progress: 409 conflict with a summary of each side", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("upgrade_guest_to_auth", conflictRow());
    queue("resolve_account_progress_conflict_keep_guest", {
      status: "ACCOUNT_PROGRESS_CONFLICT",
      archived_guest_id: GUEST,
      binding_id: null,
      archive_receipt_id: null,
      error_code: "ACCOUNT_PROGRESS_CONFLICT",
    });
    stateRows.set(AUTH, stateRow({ money: 900, total_money_earned: 50_000, buildings_count: 9, game_tick: 7000 }));
    stateRows.set(GUEST, stateRow({ money: 16_162, total_money_earned: 80_000, buildings_count: 14, game_tick: 49_618 }));

    const r = await run();
    expect(r.kind).toBe("conflict");
    if (r.kind !== "conflict") return;
    expect(r.conflict.reason).toBe("ACCOUNT_PROGRESS_CONFLICT");
    expect(r.conflict.survivingUserId).toBe(AUTH);
    expect(r.conflict.archivedGuestId).toBe(GUEST);
    expect(r.conflict.authProgress).toEqual({
      money: 900, totalMoneyEarned: 50_000, buildingsCount: 9, gameTick: 7000,
    });
    expect(r.conflict.guestProgress).toEqual({
      money: 16_162, totalMoneyEarned: 80_000, buildingsCount: 14, gameTick: 49_618,
    });
  });

  it("conflict stays a 409 (never 500) when migration 105 is not applied yet", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("upgrade_guest_to_auth", conflictRow());
    // keep_guest RPC missing -> PostgREST error.
    const r = await run();
    expect(r.kind).toBe("conflict");
    if (r.kind === "conflict") {
      expect(r.conflict.reason).toBe("ACCOUNT_PROGRESS_CONFLICT");
    }
  });

  it("a summary read failure still returns the conflict (summary null)", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("upgrade_guest_to_auth", conflictRow());
    stateRows.set(AUTH, new Error("db down") as unknown as Record<string, unknown>);
    const r = await run();
    expect(r.kind).toBe("conflict");
    if (r.kind === "conflict") {
      expect(r.conflict.authProgress).toBeNull();
      expect(r.conflict.guestProgress).toBeNull();
    }
  });

  it("explicit 'keep my account': guest binding released before the upgrade", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("resolve_account_progress_conflict_keep_auth", {
      status: "OK_KEPT_AUTH",
      archived_guest_id: GUEST,
      binding_id: "binding-auth",
      error_code: null,
    });
    queue("upgrade_guest_to_auth", upgradeRow("OK_EXISTING"));
    stateRows.set(AUTH, stateRow({ money: 900, buildings_count: 9 }));

    const r = await run({ conflictResolution: "keep_auth" });
    expect(r.kind).toBe("ready");
    if (r.kind === "ready") expect(r.ready.gameState.money).toBe(900);
    const order = rpc.calls.map((c) => c.fn);
    expect(order.indexOf("resolve_account_progress_conflict_keep_auth")).toBeLessThan(
      order.indexOf("upgrade_guest_to_auth"),
    );
  });

  it("explicit 'use this device's progress': account takes guest save, old save archived", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("resolve_account_progress_conflict_keep_guest", {
      status: "OK_KEPT_GUEST",
      archived_guest_id: GUEST,
      binding_id: "binding-auth",
      archive_receipt_id: "archive-receipt-1",
      error_code: null,
    });
    queue("upgrade_guest_to_auth", upgradeRow("OK_EXISTING"));
    stateRows.set(AUTH, stateRow({ money: 16_162, buildings_count: 14 }));

    const r = await run({ conflictResolution: "keep_guest" });
    expect(r.kind).toBe("ready");
    if (r.kind !== "ready") return;
    expect(r.ready.gameState.money).toBe(16_162);
    expect(r.ready.archiveReceiptId).toBe("archive-receipt-1");
    const explicit = callsTo("resolve_account_progress_conflict_keep_guest");
    expect(explicit[0].args.p_only_if_auth_empty).toBe(false);
  });

  it("a resolution on a device that is no longer in conflict falls through to the normal upgrade", async () => {
    queue("bootstrap_authenticated", { ...bindOk, has_game_state: false });
    queue("resolve_account_progress_conflict_keep_auth", {
      status: "NOT_IN_CONFLICT",
      archived_guest_id: null,
      binding_id: null,
      error_code: "NOT_IN_CONFLICT",
    });
    queue("upgrade_guest_to_auth", upgradeRow("OK_ARCHIVED_GUEST", { archived_guest_id: GUEST }));
    stateRows.set(AUTH, stateRow({ money: 16_162 }));

    const r = await run({ conflictResolution: "keep_auth" });
    // Fresh account: the guest progress must still be moved, never discarded.
    expect(r.kind).toBe("ready");
    if (r.kind === "ready") expect(r.ready.gameState.money).toBe(16_162);
  });
});

describe("merge failure paths fail closed", () => {
  it("DEVICE_BOUND_TO_OTHER_USER from the live RPC is a 409 conflict, not a 500", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("upgrade_guest_to_auth", upgradeRow("DEVICE_BOUND_TO_OTHER_USER", { archived_guest_id: GUEST }));
    const r = await run();
    expect(r.kind).toBe("conflict");
    if (r.kind === "conflict") expect(r.conflict.reason).toBe("DEVICE_BOUND_TO_OTHER_USER");
  });

  it("RETRYABLE_FAILURE maps to unavailable (503)", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("upgrade_guest_to_auth", {
      ...upgradeRow("RETRYABLE_FAILURE"),
      error_code: "BOOTSTRAP_UNAVAILABLE",
    });
    const r = await run();
    expect(r.kind).toBe("unavailable");
  });

  it("explicit resolution refused by the RPC never reaches the upgrade", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("resolve_account_progress_conflict_keep_guest", {
      status: "ACCOUNT_LOCKED",
      archived_guest_id: null,
      binding_id: null,
      archive_receipt_id: null,
      error_code: "STATE_RECOVERY_REQUIRED",
    });
    const r = await run({ conflictResolution: "keep_guest" });
    expect(r.kind).toBe("recovery_required");
    expect(callsTo("upgrade_guest_to_auth")).toHaveLength(0);
  });

  it("explicit resolution with the RPC unavailable fails closed (no upgrade)", async () => {
    queue("bootstrap_authenticated", bindOk);
    const r = await run({ conflictResolution: "keep_auth" });
    expect(r.kind).toBe("internal_error");
    expect(callsTo("upgrade_guest_to_auth")).toHaveLength(0);
  });

  it("conflictResolution is ignored on the guest path (no session)", async () => {
    session.userId = null;
    queue("bootstrap_guest", {
      status: "OK_EXISTING",
      user_id: GUEST,
      binding_id: "binding-guest",
      is_new_user: false,
      has_game_state: true,
      error_code: null,
    });
    stateRows.set(GUEST, stateRow({ money: 16_162 }));
    const r = await run({ conflictResolution: "keep_guest" });
    expect(r.kind).toBe("ready");
    expect(callsTo("resolve_account_progress_conflict_keep_guest")).toHaveLength(0);
  });

  it("idempotent: a second bootstrap after a merge is a plain account load", async () => {
    queue("bootstrap_authenticated", bindOk);
    queue("upgrade_guest_to_auth", upgradeRow("OK_EXISTING"));
    stateRows.set(AUTH, stateRow({ money: 16_162 }));
    const r = await run();
    expect(r.kind).toBe("ready");
    expect(callsTo("resolve_account_progress_conflict_keep_guest")).toHaveLength(0);
    expect(callsTo("resolve_account_progress_conflict_keep_auth")).toHaveLength(0);
  });
});
