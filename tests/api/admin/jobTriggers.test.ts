/**
 * Admin manual job triggers:
 *   POST /api/admin/system/jobs/market-tick
 *   POST /api/admin/system/jobs/validate-ticks
 *
 * The underlying cron routes require CRON_SECRET; these admin routes must
 * enforce admin role + write permission, run the job server-side with a
 * server-built bearer header, and write an admin audit log entry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  verifyAdmin: vi.fn(),
  getAdminRole: vi.fn(),
  logAdminAction: vi.fn(),
  marketTick: vi.fn(),
  validateTicks: vi.fn(),
}));

vi.mock("@/lib/auth/admin", () => ({
  verifyAdmin: mocks.verifyAdmin,
  withSecurityHeaders: (response: Response) => response,
}));
vi.mock("@/lib/auth/admin-helpers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/admin-helpers")>()),
  getAdminRole: mocks.getAdminRole,
  canWrite: (role: string) => role === "admin" || role === "super_admin",
  hasRole: () => true,
  logAdminAction: mocks.logAdminAction,
}));
vi.mock("@/app/api/market/tick/route", () => ({ POST: mocks.marketTick }));
vi.mock("@/app/api/platform/cron/validate-ticks/route", () => ({ POST: mocks.validateTicks }));

import { POST as triggerMarketTick } from "@/app/api/admin/system/jobs/market-tick/route";
import { POST as triggerValidateTicks } from "@/app/api/admin/system/jobs/validate-ticks/route";

const ORIGINAL_SECRET = process.env.CRON_SECRET;

beforeEach(() => {
  vi.clearAllMocks();
  process.env.CRON_SECRET = "test-cron-secret";
  mocks.verifyAdmin.mockResolvedValue({ admin: { id: "admin-1", email: "a@x.test" } });
  mocks.getAdminRole.mockResolvedValue("admin");
  mocks.logAdminAction.mockResolvedValue(undefined);
  mocks.marketTick.mockResolvedValue(NextResponse.json({ tick: 42 }));
  mocks.validateTicks.mockResolvedValue(NextResponse.json({ processed: 3 }));
});

afterEach(() => {
  if (ORIGINAL_SECRET === undefined) delete process.env.CRON_SECRET;
  else process.env.CRON_SECRET = ORIGINAL_SECRET;
});

describe.each([
  ["market-tick", () => triggerMarketTick(), mocks.marketTick, "system.trigger_market_tick", "market_tick"],
  ["validate-ticks", () => triggerValidateTicks(), mocks.validateTicks, "system.trigger_validate_ticks", "validate_ticks"],
] as const)("POST /api/admin/system/jobs/%s", (_name, call, handler, auditType, jobKey) => {
  it("returns 403 for non-admin users and never runs the job", async () => {
    mocks.verifyAdmin.mockResolvedValue({
      error: NextResponse.json({ error: "Forbidden" }, { status: 403 }),
    });
    const res = await call();
    expect(res.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    expect(mocks.logAdminAction).not.toHaveBeenCalled();
  });

  it("returns 401 without a session", async () => {
    mocks.verifyAdmin.mockResolvedValue({
      error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
    });
    const res = await call();
    expect(res.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("returns 403 for read-only (viewer) admins", async () => {
    mocks.getAdminRole.mockResolvedValue("viewer");
    const res = await call();
    expect(res.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
    expect(mocks.logAdminAction).not.toHaveBeenCalled();
  });

  it("runs the job with a server-side bearer secret for write admins and audits it", async () => {
    const res = await call();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { success: boolean; job: string };
    expect(body).toMatchObject({ success: true, job: jobKey });

    expect(handler).toHaveBeenCalledTimes(1);
    const req = handler.mock.calls[0][0] as Request;
    expect(req.method).toBe("POST");
    expect(req.headers.get("authorization")).toBe("Bearer test-cron-secret");

    expect(mocks.logAdminAction).toHaveBeenCalledWith({
      adminId: "admin-1",
      actionType: auditType,
      details: { job: jobKey, ok: true, status: 200 },
    });
  });

  it("propagates job failures and still audits them", async () => {
    handler.mockResolvedValue(NextResponse.json({ error: "busy" }, { status: 409 }));
    const res = await call();
    expect(res.status).toBe(409);
    expect(mocks.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: auditType, details: { job: jobKey, ok: false, status: 409 } }),
    );
  });

  it("fails closed (503) when CRON_SECRET is not configured", async () => {
    delete process.env.CRON_SECRET;
    const res = await call();
    expect(res.status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
    expect(mocks.logAdminAction).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: auditType }),
    );
  });
});

describe("GET /api/admin/system/jobs trigger paths", () => {
  it("points manual triggers at the admin routes, never at CRON_SECRET routes", async () => {
    vi.doMock("@/lib/db/game/market", () => ({ getLatestMarketTickInfo: vi.fn().mockResolvedValue(null) }));
    vi.doMock("@/lib/db/admin/cheatInvestigations", () => ({
      getLatestCheatInvestigation: vi.fn().mockResolvedValue(null),
    }));
    vi.resetModules();
    const { GET } = await import("@/app/api/admin/system/jobs/route");
    const res = await GET();
    const { jobs } = (await res.json()) as { jobs: Array<{ triggerPath?: string }> };
    const paths = jobs.map((j) => j.triggerPath).filter(Boolean);
    expect(paths).toEqual([
      "/api/admin/system/jobs/validate-ticks",
      "/api/admin/system/jobs/market-tick",
    ]);
  });
});
