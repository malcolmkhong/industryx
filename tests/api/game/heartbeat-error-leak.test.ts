/**
 * tests/api/game/heartbeat-error-leak.test.ts
 *
 * /api/game/session/heartbeat 503 responses carry a generic message and
 * code only; raw DB error text is logged server-side, never returned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/verifyAuth", () => ({
  verifyAuth: vi.fn(async () => ({ success: true, userId: "u1" })),
}));
vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { presence: { maxRequests: 60, windowMs: 60_000 } },
}));

const SECRET_DB_ERROR = 'insert or update on table "player_sessions" violates foreign key constraint "player_sessions_user_id_fkey"';
const state = { failUpsert: false, failProfile: false, failDisconnect: false };

const fakeDb = {
  rpc: vi.fn(async () => ({ data: "2026-12-03T00:00:00.000Z", error: null })),
  from: vi.fn((table: string) => ({
    upsert: async () => ({ error: state.failUpsert ? { message: SECRET_DB_ERROR } : null }),
    update: () => {
      const fail = table === "profiles" ? state.failProfile : state.failDisconnect;
      const result = { error: fail ? { message: SECRET_DB_ERROR } : null };
      const chain = {
        eq: () => chain,
        then: (r: (v: unknown) => unknown) => Promise.resolve(result).then(r),
      };
      return chain;
    },
  })),
};
vi.mock("@/lib/db/access", () => ({ getDbClient: () => fakeDb }));

import { DELETE, POST } from "@/app/api/game/session/heartbeat/route";

function req(method: string) {
  return new Request("http://localhost/api/game/session/heartbeat", {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "POST" ? "{}" : undefined,
  });
}

describe("heartbeat does not leak raw DB errors", () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    state.failUpsert = false;
    state.failProfile = false;
    state.failDisconnect = false;
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  async function expectGeneric503(res: Response) {
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("player_sessions_user_id_fkey");
    expect(text).not.toContain("detail");
    const body = JSON.parse(text);
    expect(body).toEqual({ error: "Presence tracking unavailable", code: "PRESENCE_UNAVAILABLE" });
    // Logged server-side for operators.
    expect(errorSpy).toHaveBeenCalledWith(expect.any(String), SECRET_DB_ERROR);
  }

  it("session upsert failure", async () => {
    state.failUpsert = true;
    await expectGeneric503(await POST(req("POST")));
  });

  it("profile last_active failure", async () => {
    state.failProfile = true;
    await expectGeneric503(await POST(req("POST")));
  });

  it("disconnect failure", async () => {
    state.failDisconnect = true;
    await expectGeneric503(await DELETE(req("DELETE")));
  });
});
