/**
 * ActiveEventChip — Phase 5 of the UI design review, wired by the header
 * UI fix plan (P1-7, P2-4, P3).
 *
 * One per active factory event. Renders a small pulsing Badge
 * (the chip) that opens a detail card with the event description,
 * its market-price effects, and the remaining time. Desktop opens the
 * card on hover / focus; mobile (`mode="tap"`) wraps the chip in a 44px
 * button that opens it on tap.
 *
 * Each event uses the canonical `<HoverCardSection>` (Phase 5.3).
 *
 * Visual contract:
 *   - Chip: outlined Badge, `h-6 text-xs px-2`, domain color,
 *     neon-pulse. Label is `name` (or `${remaining}t` when the
 *     remaining ticks are low — keeps the chip short).
 *   - Card: 256px wide, domain accent on the section header.
 *   - Effects: only `marketPriceMultiplier` effects are surfaced
 *     in the card body. Other effect types (production / power
 *     multipliers, etc.) are intentionally hidden here; the
 *     factory panel shows the full breakdown.
 */
"use client";

import { TrendingDown, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { GameEvent } from "@/lib/game/shared/types/notifications";
import { formatRemaining } from "@/lib/utils/time";
import { GameIcon } from "@/components/icons";
import { HoverCardSection } from "@/components/game/headers/parts/HoverCardSection";
import {
  HeaderInfoCard,
  type HeaderInfoCardMode,
} from "@/components/game/headers/parts/HeaderInfoCard";

export interface ActiveEventChipProps {
  event: GameEvent;
  /** "hover" (desktop, default) or "tap" (mobile). */
  mode?: HeaderInfoCardMode;
}

const SHORT_LABEL_THRESHOLD_TICKS = 50;

export function ActiveEventChip({ event, mode = "hover" }: ActiveEventChipProps) {
  const e = event;
  const isShort = e.remaining <= SHORT_LABEL_THRESHOLD_TICKS;
  const chipLabel = isShort ? `${e.remaining}t` : e.name;
  const ariaLabel = `Active event: ${e.name}, ${formatRemaining(e.remaining)} remaining`;

  const chip = (
    <Badge
      variant="outline"
      className="h-6 gap-1 text-xs border-domain/50 text-domain bg-domain/20 px-2 py-0 neon-pulse cursor-default max-w-40"
    >
      <GameIcon
        icon={e.icon}
        size={12}
        className="inline-flex shrink-0"
        aria-hidden="true"
      />
      <span className="truncate">{chipLabel}</span>
    </Badge>
  );

  const content = (
    <HoverCardSection
      title={e.name}
      accent="domain"
      icon={<GameIcon icon={e.icon} size={14} className="inline-flex" />}
    >
      <p className="text-xs text-subtle leading-relaxed">{e.description}</p>
      <div className="flex flex-wrap gap-1 pt-1">
        {e.effects
          .filter((ef) => ef.type === "marketPriceMultiplier")
          .map((ef) => (
            <span
              key={ef.id}
              className={`text-[11px] px-1 py-0.5 rounded border ${ef.value > 1 ? "border-success/40 text-success bg-success/5" : "border-danger/40 text-danger bg-danger/5"}`}
            >
              {ef.value > 1 ? (
                <TrendingUp className="w-3 h-3 inline mr-0.5" aria-hidden="true" />
              ) : (
                <TrendingDown className="w-3 h-3 inline mr-0.5" aria-hidden="true" />
              )}
              {ef.target?.slice(0, 12)}
              {(ef.target?.length ?? 0) > 12 ? "…" : ""}{" "}
              {ef.value > 1 ? "+" : ""}
              {((ef.value - 1) * 100).toFixed(0)}%
            </span>
          ))}
      </div>
      <div className="flex justify-between text-xs pt-1.5 border-t border-muted-label/20">
        <span className="text-subtle">Remaining</span>
        <span className="text-warning font-mono tabular-nums font-bold">
          {formatRemaining(e.remaining)}
        </span>
      </div>
    </HoverCardSection>
  );

  return (
    <HeaderInfoCard
      mode={mode}
      contentClassName="w-64 border-domain/30"
      content={content}
    >
      {mode === "tap" ? (
        <button
          type="button"
          aria-label={ariaLabel}
          className="min-h-11 min-w-11 px-1 inline-flex items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          {chip}
        </button>
      ) : (
        <span
          role="group"
          aria-label={ariaLabel}
          tabIndex={0}
          className="inline-flex rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          {chip}
        </span>
      )}
    </HeaderInfoCard>
  );
}
