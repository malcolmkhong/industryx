/**
 * time-audit (area A — scheduled time-based jobs).
 *
 * A5: the pg_cron job `validate-active-players-ticks` (migration 066)
 * POSTs to /api/cron/validate-ticks, but the route handler lives at
 * src/app/api/platform/cron/validate-ticks. Live DB evidence:
 * net._http_response shows only 404s for this job (12 in retention window).
 * The elapsed-time anti-cheat therefore never runs.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const MIGRATION = join(
  process.cwd(),
  "supabase/migrations/20260705120000_066_anti_cheat_cron_30min.sql",
);

const MIGRATIONS_DIR = join(process.cwd(), "supabase/migrations");

/** Latest migration (by filename order) that schedules the validate-ticks job. */
function latestCronMigration(): string {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) =>
      /cron\.schedule\(\s*'validate-active-players-ticks'/.test(
        readFileSync(join(MIGRATIONS_DIR, f), "utf8"),
      ),
    );
  const latest = files.at(-1);
  if (!latest) throw new Error("no migration schedules validate-active-players-ticks");
  return join(MIGRATIONS_DIR, latest);
}

function cronApiPath(file = MIGRATION): string {
  const sql = readFileSync(file, "utf8");
  const m = sql.match(/url\s*:=\s*'https?:\/\/[^/]+(\/api\/[^']+)'/);
  if (!m) throw new Error("cron url not found");
  return m[1];
}

describe("time-audit A: pg_cron validate-ticks wiring", () => {
  it("control: migration 066 schedules an HTTP call into /api/*", () => {
    expect(cronApiPath()).toMatch(/^\/api\/.*validate-ticks$/);
  });

  it("control: a validate-ticks route handler exists somewhere under src/app/api", () => {
    expect(
      existsSync(join(process.cwd(), "src/app/api/platform/cron/validate-ticks/route.ts")),
    ).toBe(true);
  });

  // A5 (fixed, T7): migration 096 reschedules the job to the real route.
  it("A5: the URL pg_cron calls resolves to an existing route handler", () => {
    const file = latestCronMigration();
    expect(file).toMatch(/096_tick_validation_runtime\.sql$/);
    const routeFile = join(process.cwd(), "src/app", cronApiPath(file), "route.ts");
    expect(existsSync(routeFile)).toBe(true);
  });

  it("A5: the rescheduled job embeds no secret and skips when none is configured", () => {
    const sql = readFileSync(latestCronMigration(), "utf8");
    expect(sql).toContain("vault.decrypted_secrets");
    expect(sql).toContain("current_setting('app.cron_secret', true)");
    expect(sql).toMatch(/WHERE s\.secret IS NOT NULL/);
    expect(sql).not.toMatch(/Bearer [A-Za-z0-9_-]{8,}/);
  });
});
