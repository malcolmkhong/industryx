/**
 * tests/api/test-endpoints/seedAuthMergeGate.test.ts
 *
 * /api/test/seed-auth-merge is unreachable (404, no DB access) unless the
 * explicit E2E opt-in flag is set on a non-production server.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getDbClient = vi.fn(() => null);
vi.mock("@/lib/db/access", () => ({ getDbClient: () => getDbClient() }));
vi.mock("@/lib/auth/rateLimiter", () => ({
  checkRateLimit: vi.fn(async () => null),
  RATE_LIMITS: { config: { maxRequests: 10, windowMs: 60_000 } },
}));

import { POST } from "@/app/api/test/seed-auth-merge/route";
import { isTestEndpointEnabled } from "@/lib/auth/testEndpointGate.server";

function call() {
  return POST(
    new Request("http://localhost/api/test/seed-auth-merge", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }) as never,
  );
}

describe("isTestEndpointEnabled", () => {
  it("requires the explicit flag", () => {
    expect(isTestEndpointEnabled({ NODE_ENV: "development" } as NodeJS.ProcessEnv)).toBe(false);
    expect(isTestEndpointEnabled({ NODE_ENV: "development", E2E_TEST_ENDPOINTS: "true" } as NodeJS.ProcessEnv)).toBe(false);
    expect(isTestEndpointEnabled({ NODE_ENV: "development", E2E_TEST_ENDPOINTS: "1" } as NodeJS.ProcessEnv)).toBe(true);
    expect(isTestEndpointEnabled({ NODE_ENV: "test", E2E_TEST_ENDPOINTS: "1" } as NodeJS.ProcessEnv)).toBe(true);
  });

  it("is always off in production builds and deployed Vercel envs", () => {
    expect(isTestEndpointEnabled({ NODE_ENV: "production", E2E_TEST_ENDPOINTS: "1" } as NodeJS.ProcessEnv)).toBe(false);
    expect(
      isTestEndpointEnabled({ NODE_ENV: "development", VERCEL_ENV: "preview", E2E_TEST_ENDPOINTS: "1" } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      isTestEndpointEnabled({ NODE_ENV: "development", VERCEL_ENV: "production", E2E_TEST_ENDPOINTS: "1" } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      isTestEndpointEnabled({ NODE_ENV: "development", VERCEL_ENV: "development", E2E_TEST_ENDPOINTS: "1" } as NodeJS.ProcessEnv),
    ).toBe(true);
  });
});

describe("POST /api/test/seed-auth-merge gate", () => {
  beforeEach(() => {
    getDbClient.mockClear();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("404s without touching the DB when the flag is missing", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("E2E_TEST_ENDPOINTS", "");
    const res = await call();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "Not found" });
    expect(getDbClient).not.toHaveBeenCalled();
  });

  it("404s in production even with the flag set", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("E2E_TEST_ENDPOINTS", "1");
    const res = await call();
    expect(res.status).toBe(404);
    expect(getDbClient).not.toHaveBeenCalled();
  });

  it("404s on a Vercel preview deployment even with the flag set", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("E2E_TEST_ENDPOINTS", "1");
    const res = await call();
    expect(res.status).toBe(404);
    expect(getDbClient).not.toHaveBeenCalled();
  });

  it("passes the gate (reaches DB check) with the flag on a non-production server", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("VERCEL_ENV", "");
    vi.stubEnv("E2E_TEST_ENDPOINTS", "1");
    const res = await call();
    // getDbClient() is null in this test → 503 from the next guard.
    expect(res.status).toBe(503);
    expect(getDbClient).toHaveBeenCalledTimes(1);
  });
});
