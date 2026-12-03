// ============================================
// Client view of the active global market event shipped by
// GET /api/market/state (`activeGlobalEvent`). The server already applied
// its multipliers to the quoted prices; the client only displays it.
//
// Countdown: the server sends `remainingMs` measured on the DB clock. The
// client pairs it with `performance.now()` at receipt and counts down on
// the monotonic clock — never the device wall clock. Display only.
// ============================================

import type { GameEvent } from "@/lib/game/shared/types/notifications";

export interface ClientGlobalMarketEventEffect {
  id: string;
  type: "marketPriceMultiplier";
  target: string;
  value: number;
}

export interface ClientGlobalMarketEvent {
  templateId: string;
  name: string;
  description: string;
  icon: string;
  effects: ClientGlobalMarketEventEffect[];
  expiresAt: string;
  /** Remaining ms on the server clock when the response was built. */
  remainingMs: number;
  /** `performance.now()` when the client received the response. */
  receivedAtPerfMs: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEffect(value: unknown): ClientGlobalMarketEventEffect | null {
  if (
    !isRecord(value) ||
    typeof value.id !== "string" ||
    value.type !== "marketPriceMultiplier" ||
    typeof value.target !== "string" ||
    typeof value.value !== "number" ||
    !Number.isFinite(value.value) ||
    value.value <= 0
  ) {
    return null;
  }
  return { id: value.id, type: value.type, target: value.target, value: value.value };
}

/**
 * Parse `activeGlobalEvent` from a market state response. Missing/null →
 * null (no event). Malformed → null as well: the notice is display-only
 * and must never break the market poll.
 */
export function parseClientGlobalMarketEvent(
  value: unknown,
  receivedAtPerfMs: number,
): ClientGlobalMarketEvent | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.templateId !== "string" ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    typeof value.icon !== "string" ||
    typeof value.expiresAt !== "string" ||
    typeof value.remainingMs !== "number" ||
    !Number.isFinite(value.remainingMs) ||
    value.remainingMs <= 0 ||
    !Array.isArray(value.effects) ||
    !Number.isFinite(receivedAtPerfMs)
  ) {
    return null;
  }
  const effects = value.effects.map(parseEffect);
  if (effects.some((e) => e === null)) return null;
  return {
    templateId: value.templateId,
    name: value.name,
    description: value.description,
    icon: value.icon,
    effects: effects as ClientGlobalMarketEventEffect[],
    expiresAt: value.expiresAt,
    remainingMs: value.remainingMs,
    receivedAtPerfMs,
  };
}

// ─── Display store ───────────────────────────────────────────────────
// Module-level external store (same pattern as serverClockStore): the
// event is display-only, not server game data, so it stays out of the
// persisted game store and is never sent in cloud saves.

let currentEvent: ClientGlobalMarketEvent | null = null;
const listeners = new Set<() => void>();

export function getActiveGlobalMarketEvent(): ClientGlobalMarketEvent | null {
  return currentEvent;
}

export function subscribeActiveGlobalMarketEvent(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function sameEvent(
  a: ClientGlobalMarketEvent | null,
  b: ClientGlobalMarketEvent | null,
): boolean {
  if (a === null || b === null) return a === b;
  return a.templateId === b.templateId && a.expiresAt === b.expiresAt;
}

/**
 * Record the event from a market state response. A refreshed sample of the
 * same event re-anchors the countdown (keeps it aligned with the server).
 */
export function setActiveGlobalMarketEvent(next: ClientGlobalMarketEvent | null): void {
  if (next === null && currentEvent === null) return;
  const changed = !sameEvent(currentEvent, next);
  currentEvent = next;
  if (changed || next !== null) {
    for (const listener of listeners) listener();
  }
}

/** Test-only: reset module state between tests. */
export function resetActiveGlobalMarketEventForTests(): void {
  currentEvent = null;
  listeners.clear();
}

/** Whole seconds left at monotonic time `nowPerfMs` (never negative). */
export function globalMarketEventRemainingSeconds(
  event: ClientGlobalMarketEvent,
  nowPerfMs: number,
): number {
  const elapsed = Math.max(0, nowPerfMs - event.receivedAtPerfMs);
  return Math.max(0, Math.ceil((event.remainingMs - elapsed) / 1000));
}

/**
 * Adapt to the `GameEvent` shape `ActiveEventChip` renders. One game tick
 * is one real second at 1x, so remaining seconds map to `remaining` ticks.
 */
export function globalMarketEventToChipEvent(
  event: ClientGlobalMarketEvent,
  remainingSeconds: number,
): GameEvent {
  return {
    id: `global-market-${event.templateId}-${event.expiresAt}`,
    type: "globalMarket",
    scope: "market",
    templateId: event.templateId,
    name: event.name,
    description: event.description,
    icon: event.icon,
    duration: remainingSeconds,
    remaining: remainingSeconds,
    effects: event.effects.map((e) => ({
      id: e.id,
      type: e.type,
      target: e.target,
      value: e.value,
    })),
  };
}
