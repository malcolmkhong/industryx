/**
 * Pure selection logic for the floating news ticker.
 *
 * "Relevant news" = unread notifications with a non-empty message whose
 * game tick is within `recentTicks` of the current tick, newest first,
 * capped at `maxItems`. When nothing qualifies the ticker is hidden.
 */
import type { GameNotification } from "@/lib/game/shared/types/notifications";

export interface TickerSelectionOptions {
  recentTicks: number;
  maxItems: number;
}

export function selectTickerHeadlines(
  notifications: readonly GameNotification[],
  currentTick: number,
  { recentTicks, maxItems }: TickerSelectionOptions,
): GameNotification[] {
  if (!Number.isFinite(currentTick) || maxItems <= 0) return [];
  return notifications
    .filter(
      (n) =>
        !n.read &&
        typeof n.message === "string" &&
        n.message.trim().length > 0 &&
        Number.isFinite(n.gameTick) &&
        currentTick - n.gameTick <= recentTicks,
    )
    .sort((a, b) => b.gameTick - a.gameTick)
    .slice(0, maxItems);
}

/** Scroll duration for one loop of the strip, in ms. */
export function tickerDurationMs(
  headlines: readonly GameNotification[],
  msPerChar: number,
  minMs: number,
): number {
  const chars = headlines.reduce((sum, h) => sum + h.message.length + 6, 0);
  return Math.max(minMs, chars * msPerChar);
}
