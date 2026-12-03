/**
 * Gate for E2E-only fixture routes (`/api/test/*`).
 *
 * Fail closed: the routes are reachable ONLY when ALL hold:
 *   - `E2E_TEST_ENDPOINTS === "1"` (explicit opt-in, set by Playwright's
 *     webServer env; never set in deployed environments),
 *   - `NODE_ENV !== "production"` (production builds, incl. previews),
 *   - `VERCEL_ENV` is unset or "development" (no deployed Vercel env).
 * Otherwise callers must answer 404 so the route is indistinguishable from
 * a missing one.
 */
export function isTestEndpointEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.E2E_TEST_ENDPOINTS !== "1") return false;
  if (env.NODE_ENV === "production") return false;
  const vercelEnv = env.VERCEL_ENV;
  if (vercelEnv !== undefined && vercelEnv !== "" && vercelEnv !== "development") return false;
  return true;
}
