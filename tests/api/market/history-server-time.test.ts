/**
 * tests/api/market/history-server-time.test.ts
 *
 * GET /api/market/history anchors its time window and fetchedAt on the DB
 * clock, fails closed when the clock is unavailable, and never leaks raw
 * DB error text.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DB_NOW = "2026-12-03T12:00:00.000Z";
let dbNow: string | null = DB_NOW;
let queryError: { message: string } | null = null;
const gteCalls: Array<[string, string]> = [];

function chain() {
  const c: Record<string, unknown> = {};
  c.select = () => c;
  c.order = () => c;
  c.eq = () => c;
  c.gte = (col: string, value: string) => {
    gteCalls.push([col, value]);
    return c;
  };
  c.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: queryError ? null : [{ resource_id: "iron" }], error: queryError }).then(resolve);
  return c;
}

vi.mock("@/lib/db/access", () => ({
  getDbClient: () => ({
    rpc: vi.fn(async (name: string) =>
      name === "now_iso" ? { data: dbNow, error: dbNow ? null : { message: "down" } } : { data: null, error: null },
    ),
    from: () => chain(),
  }),
}));

import { GET } from "@/app/api/market/history/route";

async function get(qs = "?resource=iron&hours=2") {
  // NextRequest-compatible for this route (only .url is read).
  const res = await GET(new Request(`http://localhost/api/market/history${qs}`) as never);
  return { res, body: await res.json() };
}

describe("GET /api/market/history — DB clock", () => {
  beforeEach(() => {
    dbNow = DB_NOW;
    queryError = null;
    gteCalls.length = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it("uses the DB clock for the window start and fetchedAt", async () => {
    const { res, body } = await get();
    expect(res.status).toBe(200);
    expect(gteCalls).toEqual([["recorded_at", "2026-12-03T10:00:00.000Z"]]);
    expect(body.fetchedAt).toBe(Date.parse(DB_NOW));
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("fails closed with 503 when the DB clock is unavailable", async () => {
    dbNow = null;
    const { res, body } = await get();
    expect(res.status).toBe(503);
    expect(body.code).toBe("SERVER_TIME_UNAVAILABLE");
    expect(gteCalls).toHaveLength(0);
  });

  it("does not leak raw DB error text", async () => {
    queryError = { message: 'relation "secret_table" does not exist' };
    const { res, body } = await get();
    expect(res.status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("secret_table");
    expect(body.code).toBe("MARKET_HISTORY_UNAVAILABLE");
  });
});
