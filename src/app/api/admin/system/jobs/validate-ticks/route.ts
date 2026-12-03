/**
 * POST /api/admin/system/jobs/validate-ticks
 *
 * Admin manual trigger for the anti-cheat "Validate Ticks" cron. Runs the
 * CRON_SECRET-protected POST /api/platform/cron/validate-ticks handler
 * in-process after admin + write-permission checks and audit-logs the run.
 */
import { POST as runValidateTicks } from "@/app/api/platform/cron/validate-ticks/route";
import { runAdminCronJob } from "@/lib/admin/jobs/adminCronTrigger.server";

export function POST() {
  return runAdminCronJob({
    key: "validate_ticks",
    auditActionType: "system.trigger_validate_ticks",
    cronPath: "/api/platform/cron/validate-ticks",
    handler: runValidateTicks,
  });
}
