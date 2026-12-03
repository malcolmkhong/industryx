// ============================================================================
// IndustriaX: shared-secret auth for cron / system-trigger routes.
//
// Verifies `Authorization: Bearer <CRON_SECRET>` with a constant-time
// comparison. Fails closed per SEC-002 / SEC-003:
//   - secret env var missing/empty  -> 503 (misconfiguration, never allow)
//   - header missing or mismatched   -> 401
// ============================================================================

import { createHash, timingSafeEqual } from "crypto";
import { NextResponse } from "next/server";

const BEARER_PREFIX = "Bearer ";

/**
 * Constant-time string equality. Both inputs are hashed to fixed-length
 * SHA-256 digests first so timingSafeEqual always sees equal-length buffers
 * and the comparison does not leak the secret length.
 */
export function constantTimeEquals(a: string, b: string): boolean {
  const da = createHash("sha256").update(a, "utf8").digest();
  const db = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(da, db) && a.length === b.length;
}

/**
 * Returns `null` when the request carries the correct bearer secret,
 * otherwise a fail-closed error response to return as-is.
 */
export function requireCronSecret(
  request: Request,
  envVarName = "CRON_SECRET",
): NextResponse | null {
  const secret = process.env[envVarName];
  if (!secret) {
    console.error(`[CronAuth] ${envVarName} is not configured; refusing request.`);
    return NextResponse.json(
      { error: "Service not configured", code: "CRON_SECRET_MISSING" },
      { status: 503 },
    );
  }

  const header = request.headers.get("authorization");
  if (!header || !header.startsWith(BEARER_PREFIX)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const provided = header.slice(BEARER_PREFIX.length);
  if (!constantTimeEquals(provided, secret)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  return null;
}
