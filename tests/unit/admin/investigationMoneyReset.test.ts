/**
 * tests/unit/admin/investigationMoneyReset.test.ts
 *
 * Admin "reset-money" lowers money to the validated cap: starting money
 * (server-owned baseline at tick 0) + max earnable over game_tick. The cap
 * is never anchored on the money under test. Writes are optimistic
 * (state_version) and audited; audit failures are not reported as success.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DB_NOW = "2026-12-03T06:00:00.000Z";

let serverRow: Record<string, unknown> | null = null;
let updateResult: { data: unknown; error: { message: string } | null } = { data: { state_version: 6 }, error: null };
let playerActionsInsertError: { message: string } | null = null;
const updates: Array<{ patch: Record<string, unknown>; eqs: Array<[string, unknown]> }> = [];
const playerActionInserts: Array<Record<string, unknown>> = [];

function serverGameStateChain() {
  const eqs: Array<[string, unknown]> = [];
  let patch: Record<string, unknown> | null = null;
  const c: Record<string, unknown> = {};
  c.select = () => c;
  c.eq = (col: string, val: unknown) => {
    eqs.push([col, val]);
    return c;
  };
  c.update = (p: Record<string, unknown>) => {
    patch = p;
    return c;
  };
  c.single = async () => ({ data: serverRow, error: serverRow ? null : { message: "none" } });
  c.maybeSingle = async () => {
    updates.push({ patch: patch ?? {}, eqs });
    return updateResult;
  };
  return c;
}

vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({
    rpc: vi.fn(async (name: string) => (name === "now_iso" ? { data: DB_NOW, error: null } : { data: null, error: null })),
    from: (table: string) => {
      if (table === "player_actions") {
        return {
          insert: async (row: Record<string, unknown>) => {
            playerActionInserts.push(row);
            return { error: playerActionsInsertError };
          },
        };
      }
      return serverGameStateChain();
    },
  }),
  createClient: vi.fn(),
}));

const logAdminAction = vi.fn();
vi.mock("@/lib/auth/admin-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/admin-helpers")>()),
  logAdminAction: (...a: unknown[]) => logAdminAction(...a),
}));
vi.mock("@/lib/admin/investigations/configLoader", () => ({
  loadInvestigationFullConfig: vi.fn(async () => ({ buildings: {} })),
}));
vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/lib/game/config/balance/balanceConfig", () => ({
  getBalance: () => ({ offline: { startingMoney: 2000 } }),
}));
// Max earnable over the window: 10 money per tick (no safety margin here).
vi.mock("@/lib/game/server-time/serverTickValidator", () => ({
  computeMaxPossibleMoney: vi.fn(
    (_s: unknown, ticks: number, _c: unknown, opts: { baselineMoney?: number }) =>
      (opts.baselineMoney ?? 0) + ticks * 10,
  ),
}));

import { handleInvestigationAction } from "@/lib/admin/investigations/actions";
import { computeMaxPossibleMoney } from "@/lib/game/server-time/serverTickValidator";
import { AdminAuditLogError } from "@/lib/db/admin/adminActions";

const ADMIN = { id: "admin-1", email: "admin@test.com" };

async function reset() {
  const res = await handleInvestigationAction(ADMIN as never, { action: "reset-money", userId: "player-1" });
  return { res, body: await res.json() };
}

describe("admin reset-money", () => {
  beforeEach(() => {
    serverRow = { money: 1_000_000, full_state: { money: 1_000_000, gameTick: 100 }, game_tick: 100, state_version: 5 };
    updateResult = { data: { state_version: 6 }, error: null };
    playerActionsInsertError = null;
    updates.length = 0;
    playerActionInserts.length = 0;
    logAdminAction.mockReset();
    logAdminAction.mockResolvedValue(undefined);
    vi.mocked(computeMaxPossibleMoney).mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("lowers inflated money to starting money + max earnable (cap not anchored on current money)", async () => {
    const { res, body } = await reset();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ success: true, resetMoney: 3000, maxPossibleMoney: 3000, wasOverMax: true });

    const opts = vi.mocked(computeMaxPossibleMoney).mock.calls[0][3] as { baselineMoney: number };
    expect(opts.baselineMoney).toBe(2000);

    expect(updates).toHaveLength(1);
    expect(updates[0].patch).toMatchObject({ money: 3000, state_version: 6 });
    expect((updates[0].patch.full_state as Record<string, unknown>).money).toBe(3000);
    expect(updates[0].eqs).toContainEqual(["state_version", 5]);

    expect(playerActionInserts[0]).toMatchObject({ action_type: "admin_money_reset", game_tick: 100, created_at: DB_NOW });
    expect(logAdminAction).toHaveBeenCalledWith(expect.objectContaining({ actionType: "admin_money_reset", targetUserId: "player-1" }));
  });

  it("keeps money that is within the validated cap", async () => {
    serverRow = { money: 2500, full_state: { money: 2500 }, game_tick: 100, state_version: 5 };
    const { body } = await reset();
    expect(body).toMatchObject({ success: true, resetMoney: 2500, wasOverMax: false });
  });

  it("returns 409 when the state changed concurrently (no audit)", async () => {
    updateResult = { data: null, error: null };
    const { res, body } = await reset();
    expect(res.status).toBe(409);
    expect(body.code).toBe("STATE_VERSION_CONFLICT");
    expect(logAdminAction).not.toHaveBeenCalled();
  });

  it("fails closed on corrupt server state without writing", async () => {
    serverRow = { money: 5, full_state: { money: Number.NaN }, game_tick: 100, state_version: 5 };
    const { res } = await reset();
    expect(res.status).toBe(503);
    expect(updates).toHaveLength(0);
  });

  it("does not report success when the admin audit write fails", async () => {
    logAdminAction.mockRejectedValue(new AdminAuditLogError("admin_money_reset"));
    const { res, body } = await reset();
    expect(res.status).toBe(500);
    expect(body).toMatchObject({ success: false, code: "ADMIN_AUDIT_LOG_FAILED" });
  });

  it("does not report success when the player_actions audit row fails", async () => {
    playerActionsInsertError = { message: "check constraint" };
    const { res, body } = await reset();
    expect(res.status).toBe(500);
    expect(body).toMatchObject({ success: false, code: "ADMIN_AUDIT_LOG_FAILED" });
  });
});
