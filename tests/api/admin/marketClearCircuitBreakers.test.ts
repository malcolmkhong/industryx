/**
 * tests/api/admin/marketClearCircuitBreakers.test.ts
 *
 * POST /api/admin/market/overview (clear circuit breakers) fails closed:
 *   - a market-state read error is not reported as "nothing to clear",
 *   - a failed updateMarketCircuitBreakers is not reported as success,
 *   - an audit-log write failure is not reported as success,
 *   - cleared_at comes from the DB clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DB_NOW = "2026-12-03T05:00:00.000Z";

vi.mock("@/lib/auth/admin", () => ({
  verifyAdmin: vi.fn(async () => ({ admin: { id: "admin-1", email: "admin@test.com" } })),
  withSecurityHeaders: (res: Response) => res,
}));
vi.mock("@/lib/auth/admin-route-guards", () => ({
  requireAdminWrite: vi.fn(async () => null),
}));
const logAdminAction = vi.fn();
vi.mock("@/lib/auth/admin-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/admin-helpers")>()),
  logAdminAction: (...a: unknown[]) => logAdminAction(...a),
}));
vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({
    rpc: vi.fn(async (name: string) => (name === "now_iso" ? { data: DB_NOW, error: null } : { data: null, error: null })),
  }),
  createClient: vi.fn(),
}));
const loadLatestMarketStateExtended = vi.fn();
const updateMarketCircuitBreakers = vi.fn();
vi.mock("@/lib/db/game/market", () => ({
  getLatestMarketStateExtended: vi.fn(),
  loadLatestMarketStateExtended: (...a: unknown[]) => loadLatestMarketStateExtended(...a),
  updateMarketCircuitBreakers: (...a: unknown[]) => updateMarketCircuitBreakers(...a),
}));
vi.mock("@/lib/db/config/configMarket", () => ({ listAllMarketConfig: vi.fn(async () => []) }));

import { POST } from "@/app/api/admin/market/overview/route";
import { AdminAuditLogError } from "@/lib/db/admin/adminActions";

const STATE = {
  tick: 9,
  prices: {},
  base_prices: {},
  volatility: 0,
  circuit_breakers: { iron: { active: true, triggered_at: "2026-12-03T04:00:00.000Z" } },
  news: [],
  updated_at: DB_NOW,
};

describe("POST /api/admin/market/overview — clear circuit breakers fails closed", () => {
  beforeEach(() => {
    loadLatestMarketStateExtended.mockReset();
    updateMarketCircuitBreakers.mockReset();
    logAdminAction.mockReset();
    loadLatestMarketStateExtended.mockResolvedValue({ ok: true, state: STATE });
    updateMarketCircuitBreakers.mockResolvedValue(true);
    logAdminAction.mockResolvedValue(undefined);
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("clears breakers with the DB clock and audits on success", async () => {
    const res = await POST();
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    const [breakers, nowIso] = updateMarketCircuitBreakers.mock.calls[0] as [Record<string, Record<string, unknown>>, string];
    expect(nowIso).toBe(DB_NOW);
    expect(breakers.iron).toMatchObject({ active: false, cleared_at: DB_NOW });
    expect(logAdminAction).toHaveBeenCalledTimes(1);
  });

  it("returns 503 (not success) when the market state read fails", async () => {
    loadLatestMarketStateExtended.mockResolvedValue({ ok: false });
    const res = await POST();
    expect(res.status).toBe(503);
    expect((await res.json()).success).toBe(false);
    expect(updateMarketCircuitBreakers).not.toHaveBeenCalled();
  });

  it("returns 500 (not success) and does not audit when the update fails", async () => {
    updateMarketCircuitBreakers.mockResolvedValue(false);
    const res = await POST();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.code).toBe("CIRCUIT_BREAKER_UPDATE_FAILED");
    expect(logAdminAction).not.toHaveBeenCalled();
  });

  it("returns 500 (not success) when the audit write fails", async () => {
    logAdminAction.mockRejectedValue(new AdminAuditLogError("market.clear_circuit_breakers"));
    const res = await POST();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.code).toBe("ADMIN_AUDIT_LOG_FAILED");
  });
});
