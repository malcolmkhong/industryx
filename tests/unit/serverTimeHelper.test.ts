// ============================================
// serverTimeHelper.test.ts — unit tests for the centralized server-time
// helper (audit 2026-07-15, BUG-074).
//
// Pure unit tests: no live Supabase, no DB. Each test instantiates a
// `TimeClient` shape with a stubbed `rpc("now_iso")`.
//
// Coverage:
//   - getServerNowISO returns ISO on success
//   - getServerNowISO throws on error (fail closed)
//   - getServerNowISO throws on null data
//   - getServerNowISOOrNull returns null instead of throwing
//   - getCurrentUtcDateISO derives YYYY-MM-DD correctly
//   - getPreviousUtcDateISO returns day-before across month boundary
//   - getPreviousUtcDateISO handles year boundary (Jan 1)
//   - compareIso returns -1/0/+1 (numeric epoch compare, B4)
//   - isExpiredIso and isValidUntilIso are mutually consistent and fail closed
//   - mixed `Z` / `±HH:MM` / microsecond forms compare as instants (B4)
//   - toUtcDateString returns the UTC date of the instant (B4)
// ============================================

import { describe, expect, it } from "vitest";
import {
  compareIso,
  getCurrentUtcDateISO,
  getPreviousUtcDateISO,
  getServerNowISO,
  getServerNowISOOrNull,
  isExpiredIso,
  isValidUntilIso,
  parseIsoToEpochMs,
  toUtcDateString,
  type TimeClient,
} from "@/lib/auth/serverTime";

function makeClient(
  iso: string | null,
  error: { message: string } | null = null,
): TimeClient {
  return {
    rpc: () => Promise.resolve({ data: iso, error }),
  };
}

const SAMPLE_ISO = "2026-07-15T12:34:56.789Z";

describe("getServerNowISO", () => {
  it("returns the RPC string on success", async () => {
    const client = makeClient(SAMPLE_ISO);
    await expect(getServerNowISO(client)).resolves.toBe(SAMPLE_ISO);
  });

  it("throws fail-closed when the RPC returns an error", async () => {
    const client = makeClient(null, { message: "db down" });
    await expect(getServerNowISO(client)).rejects.toThrow(/now_iso.*failed/);
  });

  it("throws fail-closed when the RPC returns null data", async () => {
    const client = makeClient(null);
    await expect(getServerNowISO(client)).rejects.toThrow(/no data/);
  });

  it("throws fail-closed when the RPC returns an empty string", async () => {
    const client = makeClient("");
    await expect(getServerNowISO(client)).rejects.toThrow(/no data/);
  });
});

describe("getServerNowISOOrNull", () => {
  it("returns the ISO on success", async () => {
    const client = makeClient(SAMPLE_ISO);
    await expect(getServerNowISOOrNull(client)).resolves.toBe(SAMPLE_ISO);
  });

  it("returns null instead of throwing on error", async () => {
    const client = makeClient(null, { message: "boom" });
    await expect(getServerNowISOOrNull(client)).resolves.toBeNull();
  });

  it("returns null instead of throwing on empty data", async () => {
    const client = makeClient("");
    await expect(getServerNowISOOrNull(client)).resolves.toBeNull();
  });
});

describe("getCurrentUtcDateISO", () => {
  it("extracts YYYY-MM-DD from now_iso string", async () => {
    const client = makeClient("2026-07-15T23:59:59.999Z");
    await expect(getCurrentUtcDateISO(client)).resolves.toBe("2026-07-15");
  });

  it("returns null on RPC failure (no silent fallback)", async () => {
    const client = makeClient(null, { message: "down" });
    await expect(getCurrentUtcDateISO(client)).resolves.toBeNull();
  });

  it("returns null on empty data", async () => {
    const client = makeClient("");
    await expect(getCurrentUtcDateISO(client)).resolves.toBeNull();
  });
});

describe("getPreviousUtcDateISO", () => {
  it("returns one day earlier within a month", async () => {
    const client = makeClient("2026-07-15T12:00:00.000Z");
    await expect(getPreviousUtcDateISO(client)).resolves.toBe("2026-07-14");
  });

  it("rolls back across a month boundary", async () => {
    const client = makeClient("2026-08-01T00:00:00.000Z");
    await expect(getPreviousUtcDateISO(client)).resolves.toBe("2026-07-31");
  });

  it("rolls back across a year boundary", async () => {
    const client = makeClient("2026-01-01T00:00:00.000Z");
    await expect(getPreviousUtcDateISO(client)).resolves.toBe("2025-12-31");
  });

  it("handles leap year: 2024-03-01 → 2024-02-29", async () => {
    const client = makeClient("2024-03-01T00:00:00.000Z");
    await expect(getPreviousUtcDateISO(client)).resolves.toBe("2024-02-29");
  });

  it("returns null on RPC failure", async () => {
    const client = makeClient(null, { message: "down" });
    await expect(getPreviousUtcDateISO(client)).resolves.toBeNull();
  });
});

describe("compareIso", () => {
  it("returns -1 when a < b", () => {
    expect(compareIso("2026-07-15T00:00:00.000Z", "2026-07-16T00:00:00.000Z")).toBe(
      -1,
    );
  });

  it("returns +1 when a > b", () => {
    expect(compareIso("2026-07-16T00:00:00.000Z", "2026-07-15T00:00:00.000Z")).toBe(
      1,
    );
  });

  it("returns 0 when equal", () => {
    expect(compareIso("2026-07-15T12:00:00.000Z", "2026-07-15T12:00:00.000Z")).toBe(
      0,
    );
  });

  it("ordering is consistent with chrono order at same precision", () => {
    const earlier = "2026-07-15T00:00:00.000Z";
    const later = "2026-07-15T00:00:00.001Z";
    expect(compareIso(earlier, later)).toBe(-1);
    expect(compareIso(later, earlier)).toBe(1);
  });
});

describe("isExpiredIso", () => {
  it("returns true when expiresAt < now (clearly past)", () => {
    expect(
      isExpiredIso("2026-07-15T00:00:00.000Z", "2026-07-16T00:00:00.000Z"),
    ).toBe(true);
  });

  it("returns false when expiresAt > now (still valid)", () => {
    expect(
      isExpiredIso("2026-07-16T00:00:00.000Z", "2026-07-15T00:00:00.000Z"),
    ).toBe(false);
  });

  it("returns false at exact equality (boundary not yet expired)", () => {
    expect(
      isExpiredIso("2026-07-15T12:00:00.000Z", "2026-07-15T12:00:00.000Z"),
    ).toBe(false);
  });
});

describe("isValidUntilIso", () => {
  it("returns true when validUntil > now (still valid)", () => {
    expect(
      isValidUntilIso("2026-07-16T00:00:00.000Z", "2026-07-15T00:00:00.000Z"),
    ).toBe(true);
  });

  it("returns false when validUntil < now (no longer valid)", () => {
    expect(
      isValidUntilIso("2026-07-14T00:00:00.000Z", "2026-07-15T00:00:00.000Z"),
    ).toBe(false);
  });

  it("returns false at exact equality (boundary no longer valid)", () => {
    expect(
      isValidUntilIso("2026-07-15T12:00:00.000Z", "2026-07-15T12:00:00.000Z"),
    ).toBe(false);
  });

  it("agrees with isExpiredIso at strict inequality (a < b, a > b)", () => {
    // At a < b: isExpiredIso=true, isValidUntilIso=false (negations agree)
    expect(
      isExpiredIso("2026-07-15T00:00:00.000Z", "2026-07-16T00:00:00.000Z"),
    ).toBe(true);
    expect(
      isValidUntilIso("2026-07-15T00:00:00.000Z", "2026-07-16T00:00:00.000Z"),
    ).toBe(false);

    // At a > b: isExpiredIso=false, isValidUntilIso=true (negations agree)
    expect(
      isExpiredIso("2026-07-16T00:00:00.000Z", "2026-07-15T00:00:00.000Z"),
    ).toBe(false);
    expect(
      isValidUntilIso("2026-07-16T00:00:00.000Z", "2026-07-15T00:00:00.000Z"),
    ).toBe(true);
  });

  it("treats exact equality as boundary: isValidUntilIso=false, isExpiredIso=false", () => {
    // Documented boundary semantics:
    //   - isExpiredIso uses `<`, so equality is "not yet expired" (false).
    //   - isValidUntilIso uses `>`, so equality is "not still valid" (false).
    // The helpers are NOT mutual negations at the boundary by design —
    // the caller decides which interpretation fits the use case.
    const a = "2026-07-15T12:00:00.000Z";
    const b = "2026-07-15T12:00:00.000Z";
    expect(isExpiredIso(a, b)).toBe(false);
    expect(isValidUntilIso(a, b)).toBe(false);
  });
});

describe("B4: mixed precision / offsets compare as instants", () => {
  it("compareIso treats Z, +00:00, +00 and microsecond forms of one instant as equal", () => {
    expect(compareIso("2026-07-15T10:00:00+00:00", "2026-07-15T10:00:00.000Z")).toBe(0);
    expect(compareIso("2026-07-15 10:00:00.123456+00", "2026-07-15T10:00:00.123Z")).toBe(0);
    expect(compareIso("2026-07-15T12:00:00+02:00", "2026-07-15T10:00:00Z")).toBe(0);
  });

  it("truncates (not rounds) sub-millisecond digits", () => {
    expect(compareIso("2026-07-15T10:00:00.123999Z", "2026-07-15T10:00:00.123Z")).toBe(0);
    expect(compareIso("2026-07-15T10:00:00.124Z", "2026-07-15T10:00:00.123999Z")).toBe(1);
  });

  it("orders across offsets where lexicographic order is wrong", () => {
    // Lexicographically "09:30-05:00" < "10:00Z", but it is 14:30Z.
    expect(compareIso("2026-07-15T09:30:00-05:00", "2026-07-15T10:00:00Z")).toBe(1);
    expect(isExpiredIso("2026-07-15T09:30:00-05:00", "2026-07-15T10:00:00.000Z")).toBe(false);
    expect(isValidUntilIso("2026-07-15T09:30:00-05:00", "2026-07-15T10:00:00.000Z")).toBe(true);
  });

  it("fails closed on unparseable input", () => {
    expect(() => compareIso("garbage", "2026-07-15T10:00:00Z")).toThrow(RangeError);
    expect(() => compareIso("2026-07-15T10:00:00", "2026-07-15T10:00:00Z")).toThrow(RangeError); // no offset
    expect(() => compareIso("2026-02-30T10:00:00Z", "2026-07-15T10:00:00Z")).toThrow(RangeError);
    expect(isExpiredIso("garbage", "2026-07-15T10:00:00.000Z")).toBe(true);
    expect(isExpiredIso("2026-07-15T10:00:00.000Z", "")).toBe(true);
    expect(isValidUntilIso("garbage", "2026-07-15T10:00:00.000Z")).toBe(false);
  });

  it("parseIsoToEpochMs returns epoch ms or null", () => {
    expect(parseIsoToEpochMs("2026-07-15T10:00:00.123456+00:00")).toBe(
      Date.parse("2026-07-15T10:00:00.123Z"),
    );
    expect(parseIsoToEpochMs("2026-07-15T10:00Z")).toBe(Date.parse("2026-07-15T10:00:00Z"));
    expect(parseIsoToEpochMs("2026-07-15T10:00:00+0530")).toBe(Date.parse("2026-07-15T04:30:00Z"));
    expect(parseIsoToEpochMs("2026-07-15T24:00:00Z")).toBeNull();
    expect(parseIsoToEpochMs("2026-07-15T10:00:00+25:00")).toBeNull();
    expect(parseIsoToEpochMs(null)).toBeNull();
    expect(parseIsoToEpochMs(1234)).toBeNull();
  });
});

describe("toUtcDateString", () => {
  it("accepts Postgres-style ISO with `T` separator", () => {
    expect(toUtcDateString("2026-07-15T12:34:56.789Z")).toBe("2026-07-15");
  });

  it("returns the UTC calendar date of offset timestamps", () => {
    expect(toUtcDateString("2026-07-15T23:30:00-05:00")).toBe("2026-07-16");
    expect(toUtcDateString("2026-07-16T03:00:00+08:00")).toBe("2026-07-15");
    expect(toUtcDateString("2026-07-15 12:00:00.123456+00")).toBe("2026-07-15");
  });

  it("returns null for unparseable or offset-less timestamps and bad dates", () => {
    expect(toUtcDateString("garbage")).toBeNull();
    expect(toUtcDateString("2026-07-15T12:00:00")).toBeNull();
    expect(toUtcDateString("2026-02-30")).toBeNull();
  });

  it("accepts date-only strings", () => {
    expect(toUtcDateString("2026-07-15")).toBe("2026-07-15");
  });

  it("returns null for null input", () => {
    expect(toUtcDateString(null)).toBeNull();
  });

  it("returns null for undefined input", () => {
    expect(toUtcDateString(undefined)).toBeNull();
  });
});
