/**
 * HeaderLogo — Phase 5.2 of the UI design review, wired by the header UI
 * fix plan (P1-7, P2-4, P3).
 *
 * The BrandLogo + INDUSTRIAX text + detail card. Desktop opens the card
 * on hover / focus; mobile (`mode="tap"`, usually `compact`) shows only
 * the logo mark as a 44px button that opens the card on tap.
 *
 * `subtitleClassName` lets the consumer gate the "Factory Dominion"
 * subtitle by breakpoint (DesktopHeader shows it at xl+ only).
 */
"use client";

import { type ReactNode } from "react";
import { BrandLogo, GameIcon } from "@/components/icons";
import {
  HeaderInfoCard,
  type HeaderInfoCardMode,
} from "@/components/game/headers/parts/HeaderInfoCard";
import { cn } from "@/lib/utils";

export interface HeaderLogoProps {
  buildingsCount: number;
  gameTick: number;
  corporationPoints: number;
  userName: string;
  /** Optional extra children rendered inside the card body grid. */
  children?: ReactNode;
  /** "hover" (desktop, default) or "tap" (mobile). */
  mode?: HeaderInfoCardMode;
  /** Render the logo mark only (mobile). */
  compact?: boolean;
  /** Breakpoint gate for the subtitle, e.g. `hidden xl:block`. */
  subtitleClassName?: string;
}

export function HeaderLogo({
  buildingsCount,
  gameTick,
  corporationPoints,
  userName,
  children,
  mode = "hover",
  compact = false,
  subtitleClassName,
}: HeaderLogoProps) {
  const content = (
    <>
      <div className="bg-linear-to-r from-brand/20 to-success/20 px-3 py-2 border-b border-brand/20">
        <p className="text-xs font-bold text-brand inline-flex items-center gap-1.5">
          <GameIcon ui="money" size={14} className="inline-flex" /> INDUSTRIAX
        </p>
        <p className="text-[11px] text-subtle mt-0.5">
          Factory Dominion — v1.0
        </p>
      </div>
      <div className="px-3 py-2 space-y-2">
        <p className="text-xs text-subtle leading-relaxed">
          A resource-management idle empire. Build extractors, process
          materials, research tech, and expand into megaprojects across 5
          tiers.
        </p>
        <div className="grid grid-cols-2 gap-1.5 pt-1.5 border-t border-muted-label/20">
          <Stat label="Total Buildings" value={buildingsCount} />
          <Stat label="Time" value={gameTick.toLocaleString()} />
          <Stat
            label="Prestige Points"
            value={`${corporationPoints} CP`}
            valueClassName="text-premium"
          />
          <Stat label="Player" value={userName} truncate />
        </div>
        {children}
      </div>
    </>
  );

  const trigger = compact ? (
    <button
      type="button"
      aria-label="IndustriaX — about this game"
      className="h-11 w-11 min-h-11 min-w-11 shrink-0 flex items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
    >
      <BrandLogo size="sm" />
    </button>
  ) : (
    <div
      className="flex items-center gap-2.5 shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand rounded-lg"
      tabIndex={0}
    >
      <BrandLogo size="md" />
      <div>
        <h1 className="text-sm font-bold text-brand neon-glow-cyan tracking-wider leading-tight">
          INDUSTRIAX
        </h1>
        <p className={cn("text-[11px] text-subtle leading-tight", subtitleClassName)}>
          Factory Dominion
        </p>
      </div>
    </div>
  );

  return (
    <HeaderInfoCard
      mode={mode}
      openDelay={300}
      align="start"
      contentClassName="w-80 max-w-[calc(100vw-1rem)] border-brand/30"
      content={content}
    >
      {trigger}
    </HeaderInfoCard>
  );
}

function Stat({
  label,
  value,
  valueClassName = "text-subtle",
  truncate = false,
}: {
  label: string;
  value: ReactNode;
  valueClassName?: string;
  truncate?: boolean;
}) {
  return (
    <div className="text-xs">
      <div className="text-muted-label">{label}</div>
      <div
        className={`${valueClassName} font-mono tabular-nums font-semibold ${truncate ? "truncate" : ""}`}
      >
        {value}
      </div>
    </div>
  );
}
