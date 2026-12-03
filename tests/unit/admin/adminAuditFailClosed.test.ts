/**
 * tests/unit/admin/adminAuditFailClosed.test.ts
 *
 * Admin audit writes fail closed: logAdminAction / logAdminActionResource
 * throw AdminAuditLogError when the insert fails, and the route helpers
 * turn that into a non-success response instead of swallowing it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

let insertResult: { error: { message: string } | null } = { error: null };
let createClientThrows = false;
const insert = vi.fn(async () => insertResult);

vi.mock("@/lib/db/access", () => ({
  createClient: vi.fn(async () => {
    if (createClientThrows) throw new Error("no client");
    return { from: () => ({ insert }) };
  }),
  getDbClient: vi.fn(() => null),
}));

import {
  AdminAuditLogError,
  logAdminAction,
  logAdminActionResource,
} from "@/lib/db/admin/adminActions";
import { adminAuditFailureResponse, auditOrFailure } from "@/lib/auth/admin-helpers";

describe("admin audit writes fail closed", () => {
  beforeEach(() => {
    insertResult = { error: null };
    createClientThrows = false;
    insert.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("logAdminAction resolves when the insert succeeds", async () => {
    await expect(
      logAdminAction({ adminId: "a", actionType: "lock_account", targetUserId: "u" }),
    ).resolves.toBeUndefined();
    expect(insert).toHaveBeenCalledTimes(1);
  });

  it("logAdminAction throws AdminAuditLogError when the insert returns an error", async () => {
    insertResult = { error: { message: "permission denied" } };
    await expect(logAdminAction({ adminId: "a", actionType: "lock_account" })).rejects.toBeInstanceOf(
      AdminAuditLogError,
    );
  });

  it("logAdminAction throws AdminAuditLogError when the client cannot be created", async () => {
    createClientThrows = true;
    await expect(logAdminAction({ adminId: "a", actionType: "lock_account" })).rejects.toBeInstanceOf(
      AdminAuditLogError,
    );
  });

  it("logAdminActionResource throws AdminAuditLogError on insert error", async () => {
    insertResult = { error: { message: "check constraint" } };
    await expect(
      logAdminActionResource({ adminId: "a", actionType: "market.update_resource", targetId: "iron" }),
    ).rejects.toBeInstanceOf(AdminAuditLogError);
  });

  it("auditOrFailure returns null on success and a 500 non-success response on audit failure", async () => {
    await expect(auditOrFailure(async () => undefined)).resolves.toBeNull();

    const res = await auditOrFailure(async () => {
      throw new AdminAuditLogError("system.clear_canonical_cache");
    });
    expect(res?.status).toBe(500);
    const body = await res!.json();
    expect(body).toMatchObject({ success: false, code: "ADMIN_AUDIT_LOG_FAILED" });
  });

  it("auditOrFailure rethrows non-audit errors", async () => {
    await expect(auditOrFailure(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
  });

  it("adminAuditFailureResponse never reports success", async () => {
    const res = adminAuditFailureResponse(new AdminAuditLogError("lock_account"));
    expect(res.status).toBe(500);
    expect((await res.json()).success).toBe(false);
  });
});
