// ============================================
// serverTime.ts — single authoritative UTC clock source for server code.
//
// All server-authoritative time reads in IndustriaX MUST go through
// `getServerNowISO(supabase)`. The helper delegates to the Postgres
// `now_iso()` RPC (defined in supabase/migrations/20260615091957_now_iso_function.sql)
// which returns `to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`.
//
// Rationale (audit 2026-07-15, BUG-074):
//   - One global UTC clock — every player observes the same timestamp
//     via the same shared Postgres session.
//   - Eliminates Node-clock drift (containers/serverless time can swing
//     seconds to minutes from the DB clock).
//   - Eliminates the silent `new Date().toISOString()` fallback that
//     violated SEC-002 fail-closed semantics in /api/game/state/sync.
//
// Companion helpers:
//   - `compareIso`, `isExpiredIso` and `isValidUntilIso` parse both sides
//     to epoch ms (`parseIsoToEpochMs`: `Z` / `±HH:MM` offsets, fraction
//     truncated to ms) and compare numerically, so PostgREST
//     `…+00:00` / microsecond forms and now_iso `…Z` forms agree
//     (SERVER_TIME_AUDIT B4). Unparseable input fails closed instead of
//     silently becoming `Invalid Date` (NaN).
//   - `getCurrentUtcDateISO` derives YYYY-MM-DD from the same DB-anchored
//     ISO so the daily-reset boundary is identical to the tick boundary.
//
// See `docs/SERVER_TICK_CHAIN_PLAN.md` for the canonical tick chain.
// ============================================

/**
 * Minimal Supabase client shape required by the time helpers.
 *
 * We do not import the full Supabase client type here because (a) this
 * module is referenced by route handlers that may have a service-role
 * or request-scoped client, (b) keeping the surface minimal lets unit
 * tests pass a tiny fake, and (c) it documents the contract — only
 * `rpc("now_iso")` is needed.
 *
 * The `rpc` return is typed as a `PromiseLike` because the real Supabase
 * client returns a `PostgrestFilterBuilder` (thenable) rather than a
 * native `Promise`. `await`-ing either is identical at runtime.
 */
export interface TimeClient {
  rpc: (
    functionName: "now_iso",
    args?: Record<string, never>,
  ) => PromiseLike<{
    data: string | null;
    error: { message: string } | null;
  }>;
}

/**
 * Read the authoritative UTC timestamp from Postgres.
 *
 * Returns the ISO string on success. On error the helper throws so the
 * caller MUST surface it as a fail-closed error (per SEC-002).
 *
 * @throws Error when `now_iso()` returns an error or null data.
 */
export async function getServerNowISO(
  supabase: TimeClient,
): Promise<string> {
  const { data, error } = await supabase.rpc("now_iso");
  if (error) {
    throw new Error(
      `[serverTime] now_iso() RPC failed: ${error.message ?? "unknown"}. ` +
        `Per RULES.md [SEC-002]: refuse to proceed.`,
    );
  }
  if (data == null || data === "") {
    throw new Error(
      `[serverTime] now_iso() returned no data. ` +
        `Per RULES.md [SEC-002]: refuse to proceed.`,
    );
  }
  const iso = String(data);
  // SERVER_TIME_AUDIT B5 / D2: a proxy error page or any other non-ISO
  // payload must never become a timestamp or a daily-reset key.
  if (!isStrictUtcIsoTimestamp(iso)) {
    throw new Error(
      `[serverTime] Invalid timestamp from now_iso() (not strict UTC ISO-8601). ` +
        `Per RULES.md [SEC-002]: refuse to proceed.`,
    );
  }
  return iso;
}

const STRICT_UTC_ISO_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/;

/**
 * True when `value` is a strict UTC ISO-8601 timestamp in the shape
 * `now_iso()` emits (`YYYY-MM-DDTHH:MI:SS[.f{1,6}]Z`), parses to a finite
 * instant, and names a real calendar date (no `2026-02-30` roll-over).
 * The `Z` suffix is required because callers slice the first ten
 * characters as the UTC date (`getCurrentUtcDateISO`).
 */
export function isStrictUtcIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !STRICT_UTC_ISO_RE.test(value)) {
    return false;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return false;
  return new Date(ms).toISOString().slice(0, 10) === value.slice(0, 10);
}

/**
 * Variant that returns `string | null` instead of throwing. Use this when
 * the caller wants to decide policy (e.g., routes that translate a null
 * result into a 503 response). Prefer `getServerNowISO` for helper-level
 * code so failures fail closed at the boundary.
 */
export async function getServerNowISOOrNull(
  supabase: TimeClient,
): Promise<string | null> {
  try {
    return await getServerNowISO(supabase);
  } catch {
    return null;
  }
}

// Timestamp shapes accepted by `parseIsoToEpochMs`:
//   - now_iso():   2026-07-15T10:00:00.123Z
//   - PostgREST:   2026-07-15T10:00:00.123456+00:00
//   - pg text:     2026-07-15 10:00:00.123456+00
// Date and time are mandatory, seconds/fraction optional, and an explicit
// offset (`Z`, `±HH`, `±HHMM`, `±HH:MM`) is REQUIRED — a timestamp without
// an offset has no defined instant and is rejected.
const ISO_INSTANT_RE =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|z|[+-]\d{2}(?::?\d{2})?)$/;

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function utcMsFromParts(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
): number | null {
  if (
    month < 1 || month > 12 || day < 1 || day > 31 ||
    hour > 23 || minute > 59 || second > 59
  ) {
    return null;
  }
  const t = Date.UTC(year, month - 1, day, hour, minute, second, ms);
  if (!Number.isFinite(t)) return null;
  // Reject calendar roll-over (e.g. 2026-02-30 → 2026-03-02).
  const d = new Date(t);
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return t;
}

/**
 * Parse an ISO-8601 / Postgres timestamp WITH an explicit UTC offset to
 * epoch milliseconds.
 *
 * Fractional seconds beyond millisecond precision are TRUNCATED (not
 * rounded) so `…00.123456` and `…00.123` map to the same millisecond on
 * every path. The offset is applied, so `10:00:00+00:00`, `10:00:00Z` and
 * `05:00:00-05:00` are the same instant.
 *
 * @returns epoch ms, or `null` when the input is not a valid timestamp.
 */
export function parseIsoToEpochMs(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = ISO_INSTANT_RE.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac, offset] = m;
  const ms = frac ? Number(frac.slice(0, 3).padEnd(3, "0")) : 0;
  const local = utcMsFromParts(
    Number(y), Number(mo), Number(d),
    Number(h), Number(mi), s ? Number(s) : 0, ms,
  );
  if (local == null) return null;
  let offsetMinutes = 0;
  if (offset !== "Z" && offset !== "z") {
    const sign = offset[0] === "-" ? -1 : 1;
    const digits = offset.slice(1).replace(":", "");
    const oh = Number(digits.slice(0, 2));
    const om = digits.length > 2 ? Number(digits.slice(2, 4)) : 0;
    if (oh > 23 || om > 59) return null;
    offsetMinutes = sign * (oh * 60 + om);
  }
  // local wall time = UTC + offset  →  UTC = local − offset.
  return local - offsetMinutes * 60_000;
}

/**
 * Chronological compare of two timestamps (any offset / precision accepted
 * by `parseIsoToEpochMs`), compared numerically at millisecond precision.
 *
 * @returns -1 if `a < b`, 0 if equal, +1 if `a > b`.
 * @throws RangeError when either input is not a valid timestamp — an
 *   unparseable instant has no defined order (fail closed, SEC-002).
 */
export function compareIso(a: string, b: string): number {
  const ta = parseIsoToEpochMs(a);
  const tb = parseIsoToEpochMs(b);
  if (ta == null || tb == null) {
    throw new RangeError(
      `[serverTime] compareIso: invalid timestamp (${ta == null ? "a" : "b"})`,
    );
  }
  if (ta < tb) return -1;
  if (ta > tb) return 1;
  return 0;
}

/**
 * Returns true if `expiresAtIso` is strictly before `nowIso`.
 * Equal instants are considered NOT expired.
 *
 * Inputs may use `Z` or `±HH:MM` offsets and any fractional precision
 * (compared numerically at ms precision). An unparseable input is treated
 * as EXPIRED (fail closed, SEC-002).
 */
export function isExpiredIso(
  expiresAtIso: string,
  nowIso: string,
): boolean {
  const exp = parseIsoToEpochMs(expiresAtIso);
  const now = parseIsoToEpochMs(nowIso);
  if (exp == null || now == null) return true;
  return exp < now;
}

/**
 * Returns true if `validUntilIso` is strictly after `nowIso`.
 *
 * At exact equality the validity has just ended, so this returns false.
 * This is intentionally the mirror of `isExpiredIso` at strict inequality
 * (a > b is the negation of a < b), but at equality both return false —
 * i.e. the boundary is owned by the caller: a deadline reached exactly
 * at "now" is treated as "not still valid" by this helper.
 *
 * An unparseable input is treated as NOT valid (fail closed, SEC-002).
 */
export function isValidUntilIso(
  validUntilIso: string,
  nowIso: string,
): boolean {
  const until = parseIsoToEpochMs(validUntilIso);
  const now = parseIsoToEpochMs(nowIso);
  if (until == null || now == null) return false;
  return until > now;
}

/**
 * Derive the current UTC calendar date (YYYY-MM-DD) from the same
 * authoritative DB clock. Replaces `new Date().toISOString().split('T')[0]`
 * patterns so the daily-reset boundary is identical to the tick boundary
 * regardless of the host container's `TZ` env var.
 *
 * Returns null when the DB clock cannot be read; callers should fail
 * closed in that case.
 */
export async function getCurrentUtcDateISO(
  supabase: TimeClient,
): Promise<string | null> {
  const iso = await getServerNowISOOrNull(supabase);
  if (iso == null) return null;
  return iso.slice(0, 10);
}

/**
 * Derive the previous UTC calendar date (YYYY-MM-DD), one day earlier
 * than `getCurrentUtcDateISO`. Pure string arithmetic on the UTC anchor
 * so it does not depend on the host's local TZ.
 *
 * Returns null when the DB clock cannot be read; callers should fail
 * closed.
 */
export async function getPreviousUtcDateISO(
  supabase: TimeClient,
): Promise<string | null> {
  const today = await getCurrentUtcDateISO(supabase);
  if (today == null) return null;
  // Parse `YYYY-MM-DD` as midnight UTC, subtract 24h, slice back to date.
  // Using midnight UTC ensures DST or TZ does not shift the date.
  const ts = Date.UTC(
    Number(today.slice(0, 4)),
    Number(today.slice(5, 7)) - 1,
    Number(today.slice(8, 10)),
    0,
    0,
    0,
    0,
  );
  return new Date(ts - 86_400_000).toISOString().slice(0, 10);
}

/**
 * Return the UTC calendar date (`YYYY-MM-DD`) of a Postgres `TIMESTAMPTZ`
 * / ISO-8601 instant.
 *
 * Accepts `T` or space separators, any fractional precision, and `Z` or
 * `±HH[:MM]` offsets; the offset is applied, so `2026-07-15T23:30:00-05:00`
 * maps to `2026-07-16`. A date-only `YYYY-MM-DD` input is returned as-is
 * (after calendar validation). Returns null for null / undefined /
 * unparseable input (including timestamps with no offset, whose instant is
 * undefined) — callers fail closed on null.
 *
 * Does NOT call the DB. Callers that need the "current UTC date" should
 * use `getCurrentUtcDateISO` instead.
 */
export function toUtcDateString(timestampIso: string | null | undefined): string | null {
  if (timestampIso == null) return null;
  const trimmed = timestampIso.trim();
  const dateOnly = DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    const ok = utcMsFromParts(
      Number(dateOnly[1]), Number(dateOnly[2]), Number(dateOnly[3]), 0, 0, 0, 0,
    );
    return ok == null ? null : trimmed;
  }
  const ms = parseIsoToEpochMs(trimmed);
  if (ms == null) return null;
  return new Date(ms).toISOString().slice(0, 10);
}
