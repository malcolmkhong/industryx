/**
 * POST /api/admin/system/jobs/market-tick
 *
 * Admin "Market Tick (Manual)" trigger. Runs the same handler as the
 * CRON_SECRET-protected POST /api/market/tick in-process, after admin +
 * write-permission checks, and audit-logs the run. The cron secret never
 * reaches the browser.
 */
import { POST as runMarketTick } from "@/app/api/market/tick/route";
import { runAdminCronJob } from "@/lib/admin/jobs/adminCronTrigger.server";

export function POST() {
  return runAdminCronJob({
    key: "market_tick",
    auditActionType: "system.trigger_market_tick",
    cronPath: "/api/market/tick",
    handler: runMarketTick,
  });
}
