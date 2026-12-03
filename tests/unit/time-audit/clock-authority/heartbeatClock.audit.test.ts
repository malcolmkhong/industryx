/**
 * time-audit (area A — clock authority).
 *
 * /api/game/session/heartbeat: `serverTime` "for client sync" and every
 * presence timestamp come from the authoritative Postgres now_iso(), not
 * the host clock; DELETE fails closed when the disconnect write fails (A10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/verifyAuth", () => ({
  verifyAuth: vi.fn(async () => ({ success: true, userId: "u1" })),
}));
vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { presence: { maxRequests: 60, windowMs: 60_000 } },
}));

const DB_NOW = "2026-07-14T12:00:00.000Z";
const state = {
  upserts: [] as Record<string, unknown>[],
  updates: [] as Record<string, unknown>[],
  failUpdate: false,
  failClock: false,
};
const fakeDb = {
  rpc: vi.fn(async () =>
    state.failClock
      ? { data: null, error: { message: "clock down" } }
      : { data: DB_NOW, error: null },
  ),
  from: vi.fn(() => ({
    upsert: async (row: Record<string, unknown>) => {
      state.upserts.push(row);
      return { error: null };
    },
    update: (row: Record<string, unknown>) => {
      state.updates.push(row);
      const result = { error: state.failUpdate ? { message: "db down" } : null };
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

describe("time-audit A: heartbeat clock", () => {
  beforeEach(() => {
    state.upserts = [];
    state.updates = [];
    state.failUpdate = false;
    state.failClock = false;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2030-01-01T00:00:00.000Z")); // host clock drifted
  });
  afterEach(() => vi.useRealTimers());

  it("control: heartbeat succeeds and returns an ISO serverTime", async () => {
    const res = await POST(req("POST"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Number.isFinite(Date.parse(body.serverTime))).toBe(true);
  });

  it("A10: serverTime returned for client sync is the DB clock (now_iso), not the host clock", async () => {
    const res = await POST(req("POST"));
    const body = await res.json();
    expect(body.serverTime).toBe(DB_NOW);
  });

  it("A10: presence timestamps written to DB come from the DB clock", async () => {
    await POST(req("POST"));
    expect(state.upserts[0].last_heartbeat_at).toBe(DB_NOW);
  });

  it("A10: DELETE fails closed when the disconnect write fails (SEC-002)", async () => {
    state.failUpdate = true;
    const res = await DELETE(req("DELETE"));
    expect(res.status).toBeGreaterThanOrEqual(500);
  });

  it("A10: DELETE writes disconnected_at from the DB clock and succeeds", async () => {
    const res = await DELETE(req("DELETE"));
    expect(res.status).toBe(200);
    expect(state.updates[0].disconnected_at).toBe(DB_NOW);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("A10: POST fails closed (503) without writing when the DB clock is unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.failClock = true;
    const res = await POST(req("POST"));
    expect(res.status).toBe(503);
    expect(state.upserts).toHaveLength(0);
  });
});