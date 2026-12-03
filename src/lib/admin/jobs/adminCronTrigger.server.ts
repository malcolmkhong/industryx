// ============================================================================
// Admin-triggered execution of CRON_SECRET-protected system jobs.
//
// The cron routes (/api/market/tick, /api/platform/cron/validate-ticks)
// require `Authorization: Bearer <CRON_SECRET>`. The admin panel cannot
// (and must not) hold that secret, so the "run now" buttons call an admin
// route that:
//   1. verifies an admin session (401/403 otherwise),
//   2. requires write permission (read-only "viewer" admins get 403),
//   3. invokes the job handler in-process with a server-built bearer
//      header (the secret never leaves the server),
//   4. writes an admin audit-log entry with the job outcome.
// Fails closed (503) when CRON_SECRET is not configured.
// ============================================================================

import { NextResponse } from "next/server";
import { verifyAdmin, withSecurityHeaders } from "@/lib/auth/admin";
import { requireAdminWrite } from "@/lib/auth/admin-route-guards";
import { auditOrFailure, logAdminAction } from "@/lib/auth/admin-helpers";

export type AdminCronJobKey = "market_tick" | "validate_ticks";

export interface AdminCronJob {
  key: AdminCronJobKey;
  /** Audit `admin_actions.action_type` (see migration 095). */
  auditActionType: "system.trigger_market_tick" | "system.trigger_validate_ticks";
  /** Path of the underlying cron route (used only to build the Request URL). */
  cronPath: string;
  handler: (request: Request) => Promise<Response>;
}

async function readJsonSafe(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return null;
  }
}

export async function runAdminCronJob(job: AdminCronJob): Promise<NextResponse> {
  const authResult = await verifyAdmin();
  if ("error" in authResult) return withSecurityHeaders(authResult.error);

  const writeError = await requireAdminWrite(
    authResult.admin,
    "Write permission required to trigger system jobs",
  );
  if (writeError) return writeError;

  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error(`[AdminJobs] CRON_SECRET not configured; refusing ${job.key}`);
    // Already a non-success response: an audit-write failure here is
    // logged by logAdminAction and must not mask the original error.
    await auditOrFailure(() =>
      logAdminAction({
        adminId: authResult.admin.id,
        actionType: job.auditActionType,
        details: { job: job.key, ok: false, status: 503, reason: "CRON_SECRET_MISSING" },
      }),
    );
    return withSecurityHeaders(
      NextResponse.json(
        { success: false, error: "Job trigger not configured", code: "CRON_SECRET_MISSING" },
        { status: 503 },
      ),
    );
  }

  let upstream: Response;
  try {
    upstream = await job.handler(
      new Request(new URL(job.cronPath, "http://internal.invalid"), {
        method: "POST",
        headers: { authorization: `Bearer ${secret}` },
      }),
    );
  } catch (err) {
    console.error(`[AdminJobs] ${job.key} handler threw:`, err);
    // Already a non-success response (see above).
    await auditOrFailure(() =>
      logAdminAction({
        adminId: authResult.admin.id,
        actionType: job.auditActionType,
        details: { job: job.key, ok: false, status: 500, reason: "HANDLER_THREW" },
      }),
    );
    return withSecurityHeaders(
      NextResponse.json({ success: false, error: "Job failed" }, { status: 500 }),
    );
  }

  const result = await readJsonSafe(upstream);
  const auditFailure = await auditOrFailure(() =>
    logAdminAction({
      adminId: authResult.admin.id,
      actionType: job.auditActionType,
      details: { job: job.key, ok: upstream.ok, status: upstream.status },
    }),
  );
  // The job ran but was not audited: never report success.
  if (auditFailure) return withSecurityHeaders(auditFailure);

  return withSecurityHeaders(
    NextResponse.json(
      { success: upstream.ok, job: job.key, status: upstream.status, result },
      { status: upstream.ok ? 200 : upstream.status },
    ),
  );
}
