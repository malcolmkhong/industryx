// ============================================
// offlineSettlementSummary — server-owned "while you were away" record.
//
// SERVER_TIME_AUDIT T10: any authoritative settlement (action, live tick,
// offline-progress) now credits the full elapsed gap up to the catch-up
// cap, so whichever request arrives first after an absence earns the
// offline production. To keep the offline dialog working regardless of
// request ordering, a settlement whose gap is ≥ min_offline_ms records
// what it credited in `full_state._offlineSettlement`. The offline-progress
// route returns that record and clears it in the same CAS write.
//
// The record is informational only (the economy effect is already in the
// state). It is server-owned: client payloads must never write it.
// ============================================

export const OFFLINE_SETTLEMENT_KEY = "_offlineSettlement" as const;

export interface OfflineSettlementSummary {
  ticksApplied: number;
  elapsedMs: number;
  /** Cash credited to `money` (production, auto-collected payouts, …). */
  moneyEarned: number;
  /**
   * Payouts accrued to `pendingPayout` (auto-collect off) during the
   * settlement — earned but not yet in `money`; collected via
   * collect_payout. Reported separately so the dialog is truthful
   * without double counting once the player collects.
   */
  pendingPayoutEarned: number;
  resourcesEarned: Record<string, number>;
  /** DB-clock ISO timestamp of the latest settlement folded in. */
  settledAt: string;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

/**
 * Narrow a persisted `_offlineSettlement` value. Returns null for absent or
 * malformed records (a malformed record is dropped, never trusted).
 */
export function readOfflineSettlementSummary(
  state: Record<string, unknown>,
): OfflineSettlementSummary | null {
  const raw = state[OFFLINE_SETTLEMENT_KEY];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const ticksApplied = finiteNonNegative(obj.ticksApplied);
  const elapsedMs = finiteNonNegative(obj.elapsedMs);
  const moneyEarned = finiteNonNegative(obj.moneyEarned);
  if (
    ticksApplied === null ||
    !Number.isSafeInteger(ticksApplied) ||
    elapsedMs === null ||
    moneyEarned === null ||
    typeof obj.settledAt !== "string"
  ) {
    return null;
  }
  // Absent on records written before the field existed → 0. Present but
  // malformed → the whole record is dropped (never trusted).
  const pendingPayoutEarned =
    obj.pendingPayoutEarned === undefined ? 0 : finiteNonNegative(obj.pendingPayoutEarned);
  if (pendingPayoutEarned === null) return null;
  const resourcesEarned: Record<string, number> = {};
  const rawResources = obj.resourcesEarned;
  if (rawResources && typeof rawResources === "object" && !Array.isArray(rawResources)) {
    for (const [k, v] of Object.entries(rawResources as Record<string, unknown>)) {
      const n = finiteNonNegative(v);
      if (n !== null && n > 0) resourcesEarned[k] = n;
    }
  }
  return {
    ticksApplied,
    elapsedMs,
    moneyEarned,
    pendingPayoutEarned,
    resourcesEarned,
    settledAt: obj.settledAt,
  };
}

function nonNegativeDelta(before: unknown, after: unknown): number {
  const b = Number(before);
  const a = Number(after);
  return Number.isFinite(b) && Number.isFinite(a) ? Math.max(0, a - b) : 0;
}

function numericRecord(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/**
 * Fold one settlement into the pending summary on `after` (returns a new
 * object; inputs untouched). No-op when the gap is shorter than
 * `minOfflineMs` or no ticks were applied.
 */
export function foldOfflineSettlement<T extends object>(
  before: object,
  after: T,
  settlement: { ticks: number; elapsedMs: number },
  minOfflineMs: number,
  settledAt: string,
): T {
  if (settlement.ticks <= 0 || settlement.elapsedMs < minOfflineMs) return after;

  const beforeRec = before as Record<string, unknown>;
  const afterRec = after as Record<string, unknown>;
  const moneyDelta = nonNegativeDelta(beforeRec.money, afterRec.money);
  // A settlement never collects pending payouts (only collect_payout
  // does), so the pendingPayout growth is exactly what accrued.
  const pendingDelta = nonNegativeDelta(beforeRec.pendingPayout, afterRec.pendingPayout);

  const beforeResources = numericRecord(beforeRec.resources);
  const afterResources = numericRecord(afterRec.resources);
  const pending = readOfflineSettlementSummary(afterRec);
  const resourcesEarned: Record<string, number> = { ...(pending?.resourcesEarned ?? {}) };
  for (const [k, v] of Object.entries(afterResources)) {
    const delta = v - (beforeResources[k] ?? 0);
    if (delta > 0) resourcesEarned[k] = (resourcesEarned[k] ?? 0) + delta;
  }

  const summary: OfflineSettlementSummary = {
    ticksApplied: (pending?.ticksApplied ?? 0) + settlement.ticks,
    elapsedMs: (pending?.elapsedMs ?? 0) + settlement.elapsedMs,
    moneyEarned: (pending?.moneyEarned ?? 0) + moneyDelta,
    pendingPayoutEarned: (pending?.pendingPayoutEarned ?? 0) + pendingDelta,
    resourcesEarned,
    settledAt,
  };
  return { ...after, [OFFLINE_SETTLEMENT_KEY]: summary };
}

/** Return a copy of `state` without the pending summary. */
export function withoutOfflineSettlement<T extends object>(state: T): T {
  const copy = { ...state } as Record<string, unknown>;
  delete copy[OFFLINE_SETTLEMENT_KEY];
  return copy as T;
}
