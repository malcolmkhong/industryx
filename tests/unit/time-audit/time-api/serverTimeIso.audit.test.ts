/**
 * time-audit (area B — time API / timestamp accuracy).
 *
 * src/lib/auth/serverTime.ts compares timestamps lexicographically and
 * assumes both sides are `YYYY-MM-DDTHH:MI:SS.mmmZ`. now_iso() does emit
 * that shape, but timestamptz columns read back through PostgREST come as
 * `YYYY-MM-DDTHH:MI:SS[.ffffff]+00:00` (variable fraction, `+00:00`).
 * Confirm-link compares DB `expires_at` against now_iso with isExpiredIso.
 * getServerNowISO also accepts any non-empty payload as "ISO".
 */
import { describe, expect, it } from "vitest";
import {
  compareIso,
  getCurrentUtcDateISO,
  getPreviousUtcDateISO,
  getServerNowISO,
  isExpiredIso,
  isValidUntilIso,
  toUtcDateString,
  type TimeClient,
} from "@/lib/auth/serverTime";

const client = (data: unknown, error: { message: string } | null = null): TimeClient => ({
  rpc: async () => ({ data: data as string | null, error }),
});

describe("time-audit B: serverTime helpers", () => {
  it("control: same-format UTC strings compare chronologically", () => {
    expect(compareIso("2026-07-15T10:00:00.000Z", "2026-07-15T10:00:00.001Z")).toBe(-1);
    expect(isExpiredIso("2026-07-15T09:59:59.999Z", "2026-07-15T10:00:00.000Z")).toBe(true);
    expect(isValidUntilIso("2026-07-15T10:00:00.001Z", "2026-07-15T10:00:00.000Z")).toBe(true);
  });

  it("control: getPreviousUtcDateISO crosses month / leap-day / DST weekends in UTC", async () => {
    expect(await getPreviousUtcDateISO(client("2028-03-01T00:00:00.000Z"))).toBe("2028-02-29");
    expect(await getPreviousUtcDateISO(client("2026-03-09T00:30:00.000Z"))).toBe("2026-03-08");
    expect(await getPreviousUtcDateISO(client("2026-11-02T06:59:59.999Z"))).toBe("2026-11-01");
  });

  it("control: getCurrentUtcDateISO fails closed (null) when the RPC errors", async () => {
    expect(await getCurrentUtcDateISO(client(null, { message: "down" }))).toBeNull();
  });

  // FIXED B4: numeric epoch compare (offsets, µs truncated to ms).
  it("B4: equal instants in PostgREST (+00:00) vs now_iso (Z) form are not 'expired'", () => {
    expect(isExpiredIso("2026-07-15T10:00:00+00:00", "2026-07-15T10:00:00.000Z")).toBe(false);
  });

  // FIXED B4: numeric epoch compare (offsets, µs truncated to ms).
  it("B4: a microsecond-precision expiry later than now is not 'expired'", () => {
    // expires 456µs AFTER now
    expect(isExpiredIso("2026-07-15T10:00:00.123456+00:00", "2026-07-15T10:00:00.123Z")).toBe(false);
  });

  // FIXED B4: numeric epoch compare (offsets, µs truncated to ms).
  it("B4: toUtcDateString converts non-UTC offsets to the UTC calendar date", () => {
    expect(toUtcDateString("2026-07-15T23:30:00-05:00")).toBe("2026-07-16");
  });

  // FIXED B5 (T8): strict ISO validation in getServerNowISO.
  it("B5: getServerNowISO rejects a non-ISO payload (fail closed)", async () => {
    await expect(getServerNowISO(client("not-a-timestamp"))).rejects.toThrow();
  });

  // FIXED B5 (T8)
  it("B5: getCurrentUtcDateISO never returns a non-date daily-reset key", async () => {
    const d = await getCurrentUtcDateISO(client("garbage-response-body"));
    expect(d === null || /^\d{4}-\d{2}-\d{2}$/.test(d)).toBe(true);
  });
});
