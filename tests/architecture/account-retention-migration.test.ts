/**
 * Pins the account retention policy and the delete-cascade fix in their
 * migrations (owner decision 2026-12-03): guests 90 days, signed-in
 * accounts 365 days, admins never, nightly job fixed, 500/run cap.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const migrationsDir = join(process.cwd(), "supabase", "migrations");
const retention = readFileSync(
  join(migrationsDir, "20261203160100_104_account_retention.sql"),
  "utf8",
);
const cascade = readFileSync(
  join(migrationsDir, "20261203160000_103_fix_delete_player_cascade.sql"),
  "utf8",
);

describe("account retention migration (104)", () => {
  it("deletes guests after 90 days and signed-in accounts after 365 days", () => {
    expect(retention).toMatch(/is_guest AND last_activity < now\(\) - interval '90 days'/);
    expect(retention).toMatch(/NOT is_guest AND last_activity < now\(\) - interval '365 days'/);
  });

  it("never selects admins", () => {
    expect(retention).toMatch(
      /NOT EXISTS \(SELECT 1 FROM public\.admin_users a WHERE a\.user_id = u\.id\)/,
    );
  });

  it("counts every activity signal, not only account creation", () => {
    for (const signal of [
      "u.last_sign_in_at",
      "p.last_active",
      "s.last_tick_at",
      "s.last_saved_at",
      "ps.last_heartbeat_at",
    ]) {
      expect(retention).toContain(signal);
    }
  });

  it("caps deletions per run at 500", () => {
    expect(retention).toMatch(/LEAST\(GREATEST\(COALESCE\(p_limit, 500\), 0\), 500\)/);
    expect(retention).toMatch(/LIMIT v_limit/);
  });

  it("deletes through delete_player_cascade and is not callable by clients", () => {
    expect(retention).toContain("public.delete_player_cascade(r.id)");
    expect(retention).toMatch(/REVOKE ALL ON FUNCTION public\.run_account_retention\(integer\) FROM PUBLIC, anon, authenticated/);
  });

  it("nightly job orders rate_limits by an existing column", () => {
    expect(retention).toContain("ORDER BY window_start DESC");
    expect(retention).not.toMatch(/rate_limits ORDER BY created_at/);
  });
});

describe("delete_player_cascade fix (103)", () => {
  it("removes the profile row before the auth user", () => {
    const profileDelete = cascade.indexOf("DELETE FROM public.profiles WHERE id = p_user_id");
    const authDelete = cascade.indexOf("DELETE FROM auth.users WHERE id = p_user_id");
    expect(profileDelete).toBeGreaterThan(-1);
    expect(authDelete).toBeGreaterThan(profileDelete);
  });

  it("keeps audit rows but unlinks the deleted user", () => {
    expect(cascade).toContain("UPDATE public.admin_actions SET target_user_id = NULL");
    expect(cascade).toContain("UPDATE public.merge_audit_log SET guest_user_id = NULL");
  });

  it("is service-role only", () => {
    expect(cascade).toMatch(/REVOKE ALL ON FUNCTION public\.delete_player_cascade\(uuid\) FROM PUBLIC, anon, authenticated/);
  });
});
