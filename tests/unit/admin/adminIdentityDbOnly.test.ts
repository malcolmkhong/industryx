/**
 * tests/unit/admin/adminIdentityDbOnly.test.ts
 *
 * Admin identity comes ONLY from the admin_users table (fail closed).
 * The ADMIN_UIDS env var no longer grants admin anywhere:
 *   - src/proxy.ts admin page guard (is_game_admin RPC only),
 *   - /admin/auth/callback (admin_users row required; safe `next`),
 *   - isAdminUserIdInDb (DB errors → nobody is admin).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ─── proxy ────────────────────────────────────────────────────────────
const proxyState = {
  user: { id: "env-admin" } as { id: string } | null,
  rpc: { data: false as unknown, error: null as unknown },
};
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: proxyState.user } }) },
    rpc: async () => proxyState.rpc,
  }),
}));

// ─── db access (callback + admins helper) ─────────────────────────────
const dbState = {
  adminRecord: null as Record<string, unknown> | null,
  adminError: null as unknown,
  serviceClient: true,
  adminRows: [] as Array<{ user_id: string }> | null,
};
vi.mock("@/lib/db/access", () => ({
  createClient: async () => ({
    auth: {
      exchangeCodeForSession: async () => ({ error: null }),
      getUser: async () => ({ data: { user: { id: "env-admin" } } }),
    },
    from: () => ({
      select: async () =>
        dbState.adminRows === null
          ? { data: null, error: { message: "down" } }
          : { data: dbState.adminRows, error: null },
    }),
  }),
  getDbClient: () =>
    dbState.serviceClient
      ? {
          from: () => {
            const c: Record<string, unknown> = {};
            c.select = () => c;
            c.eq = () => c;
            c.maybeSingle = async () => ({ data: dbState.adminRecord, error: dbState.adminError });
            return c;
          },
        }
      : null,
}));
vi.mock("@/lib/db/infra/adminUidCache.server", () => ({
  getCachedAdminUids: async () => null,
  setCachedAdminUids: async () => undefined,
  invalidateAdminUidCache: () => undefined,
}));

import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { GET as adminCallback } from "@/app/admin/auth/callback/route";
import { clearAdminCache, isAdminUserIdInDb } from "@/lib/db/admin/admins";

describe("admin identity: admin_users only", () => {
  beforeEach(() => {
    vi.stubEnv("ADMIN_UIDS", "env-admin");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    proxyState.user = { id: "env-admin" };
    proxyState.rpc = { data: false, error: null };
    dbState.adminRecord = null;
    dbState.adminError = null;
    dbState.serviceClient = true;
    dbState.adminRows = [];
    clearAdminCache();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  describe("proxy /admin guard", () => {
    it("ADMIN_UIDS alone does not grant access", async () => {
      const res = await proxy(new NextRequest("http://localhost/admin"));
      expect(res.status).toBe(307);
      expect(res.headers.get("location")).toContain("/admin/login?error=unauthorized");
    });

    it("an RPC error fails closed", async () => {
      proxyState.rpc = { data: true, error: { message: "boom" } };
      const res = await proxy(new NextRequest("http://localhost/admin"));
      expect(res.headers.get("location")).toContain("error=unauthorized");
    });

    it("an admin_users member (is_game_admin=true) passes", async () => {
      proxyState.rpc = { data: true, error: null };
      const res = await proxy(new NextRequest("http://localhost/admin"));
      expect(res.headers.get("location")).toBeNull();
    });
  });

  describe("/admin/auth/callback", () => {
    const cb = (next = "/admin/players") =>
      adminCallback(new Request(`http://localhost/admin/auth/callback?code=abc&next=${encodeURIComponent(next)}`));

    it("denies an ADMIN_UIDS user who is not in admin_users", async () => {
      const res = await cb();
      expect(res.headers.get("location")).toContain("/admin/forbidden");
    });

    it("admits an admin_users member WITHOUT needing ADMIN_UIDS", async () => {
      vi.stubEnv("ADMIN_UIDS", "");
      dbState.adminRecord = { user_id: "env-admin", role: "admin" };
      const res = await cb();
      expect(res.headers.get("location")).toBe("http://localhost/admin/players");
    });

    it("fails closed when the service-role client is not configured", async () => {
      dbState.serviceClient = false;
      const res = await cb();
      expect(res.headers.get("location")).toContain("/admin/login?error=auth_failed");
    });

    it("rejects open-redirect `next` values", async () => {
      dbState.adminRecord = { user_id: "env-admin", role: "admin" };
      for (const bad of ["@evil.com", "//evil.com", "https://evil.com", "/\\evil.com"]) {
        const res = await cb(bad);
        expect(res.headers.get("location")).toBe("http://localhost/admin");
      }
    });
  });

  describe("isAdminUserIdInDb", () => {
    it("ignores ADMIN_UIDS", async () => {
      dbState.adminRows = [];
      expect(await isAdminUserIdInDb("env-admin")).toBe(false);
    });

    it("returns true for admin_users members", async () => {
      dbState.adminRows = [{ user_id: "env-admin" }];
      expect(await isAdminUserIdInDb("env-admin")).toBe(true);
    });

    it("fails closed when admin_users cannot be read", async () => {
      dbState.adminRows = null;
      expect(await isAdminUserIdInDb("env-admin")).toBe(false);
    });
  });
});
