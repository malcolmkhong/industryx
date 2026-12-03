// Offline summary truthfulness: payouts that accrued to `pendingPayout`
// (auto-collect off) during a settlement are reported separately as
// `pendingPayoutEarned` — previously the summary only counted the
// `money` delta, so the "while you were away" dialog under-reported.

import { describe, expect, it } from "vitest";
import {
  OFFLINE_SETTLEMENT_KEY,
  foldOfflineSettlement,
  readOfflineSettlementSummary,
} from "@/lib/game/actions/server/shared/offlineSettlementSummary";

const MIN = 60_000;
const settle = (ticks: number) => ({ ticks, elapsedMs: ticks * 1000 });

describe("_offlineSettlement pendingPayoutEarned", () => {
  it("reports payouts that went to pendingPayout separately from money", () => {
    const before = { money: 100, pendingPayout: 0, resources: {} };
    const after = { money: 160, pendingPayout: 900, resources: {} };
    const out = foldOfflineSettlement(before, after, settle(3600), MIN, "2026-12-03T00:00:00Z");
    const summary = readOfflineSettlementSummary(out as Record<string, unknown>);
    expect(summary?.moneyEarned).toBe(60);
    expect(summary?.pendingPayoutEarned).toBe(900);
  });

  it("split settlements sum to the single-settlement totals", () => {
    const s0 = { money: 0, pendingPayout: 0, resources: { iron: 0 } };
    const s1 = { money: 50, pendingPayout: 300, resources: { iron: 10 } };
    const s2 = { money: 120, pendingPayout: 700, resources: { iron: 25 } };
    const whole = foldOfflineSettlement(s0, s2, settle(7200), MIN, "t");
    const first = foldOfflineSettlement(s0, s1, settle(3600), MIN, "t");
    const split = foldOfflineSettlement(first, { ...s2, [OFFLINE_SETTLEMENT_KEY]: (first as Record<string, unknown>)[OFFLINE_SETTLEMENT_KEY] }, settle(3600), MIN, "t");
    const a = readOfflineSettlementSummary(whole as Record<string, unknown>);
    const b = readOfflineSettlementSummary(split as Record<string, unknown>);
    expect(b?.moneyEarned).toBe(a?.moneyEarned);
    expect(b?.pendingPayoutEarned).toBe(a?.pendingPayoutEarned);
    expect(b?.resourcesEarned).toEqual(a?.resourcesEarned);
    expect(b?.ticksApplied).toBe(a?.ticksApplied);
  });

  it("a decrease (never happens in a settlement) is not reported as negative", () => {
    const out = foldOfflineSettlement(
      { money: 10, pendingPayout: 500 },
      { money: 10, pendingPayout: 100 },
      settle(3600),
      MIN,
      "t",
    );
    expect(readOfflineSettlementSummary(out as Record<string, unknown>)?.pendingPayoutEarned).toBe(0);
  });

  it("legacy records without the field read as 0; malformed ones are dropped", () => {
    const base = { ticksApplied: 10, elapsedMs: 10_000, moneyEarned: 5, resourcesEarned: {}, settledAt: "t" };
    expect(
      readOfflineSettlementSummary({ [OFFLINE_SETTLEMENT_KEY]: base })?.pendingPayoutEarned,
    ).toBe(0);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "5"]) {
      expect(
        readOfflineSettlementSummary({
          [OFFLINE_SETTLEMENT_KEY]: { ...base, pendingPayoutEarned: bad },
        }),
      ).toBeNull();
    }
  });

  it("short gaps are not recorded", () => {
    const after = { money: 1, pendingPayout: 1 };
    expect(foldOfflineSettlement({ money: 0, pendingPayout: 0 }, after, settle(10), MIN, "t")).toBe(after);
  });
});
