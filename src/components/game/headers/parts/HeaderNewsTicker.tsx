/**
 * HeaderNewsTicker — floating, pill-shaped scrolling news ticker.
 *
 * Replaces the former full-width news row under the desktop header. It
 * floats just below the header (absolutely positioned, so it does not
 * add to the measured header height) and scrolls headlines right → left.
 *
 * - Shown only when relevant news exists (see `selectTickerHeadlines`);
 *   hidden automatically otherwise — no placeholder/welcome copy.
 * - Pauses on hover / keyboard focus.
 * - Reduced motion (OS or in-game setting): no scrolling; headlines rotate
 *   in place every `UI_CONFIG.headlineRotationMs`.
 * - Screen readers get the current headlines through a polite live region;
 *   the duplicated scrolling strip is aria-hidden.
 * - Dismiss hides it until a newer headline arrives (UI-only state).
 */
"use client";

import { useMemo, useState } from "react";
import { Newspaper, X } from "lucide-react";
import { UI_CONFIG } from "@/lib/config/uiConfig";
import { useRotatingIndex } from "@/lib/hooks/page/useRotatingIndex";
import { useReducedMotion } from "@/components/game/shared/useReducedMotion";
import type { GameNotification } from "@/lib/game/shared/types/notifications";
import {
  selectTickerHeadlines,
  tickerDurationMs,
} from "@/components/game/headers/parts/newsTickerHeadlines";

export interface HeaderNewsTickerProps {
  notifications: GameNotification[];
  /** Current server game tick, used to decide which news is still recent. */
  gameTick: number;
}

const TYPE_DOT: Record<GameNotification["type"], string> = {
  info: "bg-brand",
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-danger",
};

export function HeaderNewsTicker({ notifications, gameTick }: HeaderNewsTickerProps) {
  const reducedMotion = useReducedMotion();
  const [dismissedNewestId, setDismissedNewestId] = useState<string | null>(null);

  const headlines = useMemo(
    () =>
      selectTickerHeadlines(notifications, gameTick, {
        recentTicks: UI_CONFIG.newsTickerRecentTicks,
        maxItems: UI_CONFIG.newsTickerMaxItems,
      }),
    [notifications, gameTick],
  );

  const rotatingIndex = useRotatingIndex(
    reducedMotion ? headlines.length : 0,
    UI_CONFIG.headlineRotationMs,
  );

  const newestId = headlines[0]?.id ?? null;
  // Restart the scroll animation only when the set of headlines changes.
  const stripKey = headlines.map((h) => h.id).join("|");
  const durationMs = tickerDurationMs(
    headlines,
    UI_CONFIG.newsTickerMsPerChar,
    UI_CONFIG.newsTickerMinDurationMs,
  );

  if (headlines.length === 0 || newestId === dismissedNewestId) return null;

  const renderItem = (h: GameNotification, suffix: string) => (
    <span key={`${h.id}-${suffix}`} className="inline-flex items-center gap-2 pr-8">
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${TYPE_DOT[h.type]}`} />
      <span>{h.message}</span>
    </span>
  );

  const current = headlines[Math.min(rotatingIndex, headlines.length - 1)];

  return (
    <div
      className="news-ticker-float absolute top-full left-1/2 -translate-x-1/2 mt-2 w-[min(40rem,calc(100%-2rem))] hidden lg:flex items-center h-7 pl-2.5 pr-1 gap-2 rounded-full border border-brand/30 bg-card/90 backdrop-blur-sm shadow-lg shadow-black/40 focus-within:ring-2 focus-within:ring-brand"
      role="region"
      aria-label="Live news feed"
    >
      <Newspaper className="w-3.5 h-3.5 text-brand shrink-0" aria-hidden="true" />

      {/* Screen-reader text: the current headlines, announced politely. */}
      <ul className="sr-only" aria-live="polite" aria-atomic="true">
        {headlines.map((h) => (
          <li key={h.id}>{h.message}</li>
        ))}
      </ul>

      <div
        className="news-marquee relative flex-1 min-w-0 overflow-hidden h-full flex items-center"
        aria-hidden="true"
      >
        {reducedMotion ? (
          <span className="text-xs text-subtle truncate">{current.message}</span>
        ) : (
          <div
            key={stripKey}
            className="news-marquee-track flex w-max whitespace-nowrap text-xs text-subtle"
            style={{ animationDuration: `${durationMs}ms` }}
          >
            {headlines.map((h) => renderItem(h, "a"))}
            {headlines.map((h) => renderItem(h, "b"))}
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={() => setDismissedNewestId(newestId)}
        aria-label="Hide news ticker"
        className="shrink-0 h-5 w-5 inline-flex items-center justify-center rounded-full text-muted-label hover:text-subtle hover:bg-muted-label/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
      >
        <X className="w-3 h-3" aria-hidden="true" />
      </button>
    </div>
  );
}
