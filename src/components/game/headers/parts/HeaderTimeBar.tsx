/**
 * HeaderTimeBar — Phase 5 of the UI design review, reshaped by the
 * header UI fix plan (P1-5).
 *
 * The header shows exactly one clock: the shared world clock rendered by
 * the consumer (DesktopHeader owns `formatWorldClock(displayTick,
 * worldClock)`). This part wraps that clock trigger and attaches the
 * time detail card: current game time (in the player's tick format),
 * playtime, and game speed. The old standalone
 * "Time: 0s" readout is gone — it disagreed with the world clock.
 *
 *   <HeaderTimeBar gameTick={gameTick} tickFormat={tickFormat} gameSpeed={gameSpeed}>
 *     <div …>08:00 · tick 24</div>
 *   </HeaderTimeBar>
 *
 * C-009 note: the "paused" status row was removed — see BUG-086.
 */
"use client";

import { type ReactNode } from "react";
import { HoverCardSection } from "@/components/game/headers/parts/HoverCardSection";
import {
  HeaderInfoCard,
  type HeaderInfoCardMode,
} from "@/components/game/headers/parts/HeaderInfoCard";
import {
  formatByMode,
  formatDuration,
  type TickFormat,
} from "@/lib/utils/time";

export interface HeaderTimeBarProps {
  gameTick: number;
  tickFormat: TickFormat;
  gameSpeed: number;
  /** The visible clock element (trigger, rendered with `asChild`). */
  children: ReactNode;
  mode?: HeaderInfoCardMode;
}

export function HeaderTimeBar({
  gameTick,
  tickFormat,
  gameSpeed,
  children,
  mode = "hover",
}: HeaderTimeBarProps) {
  return (
    <HeaderInfoCard
      mode={mode}
      contentClassName="w-64 border-brand/30"
      content={<HeaderTimeCardContent gameTick={gameTick} tickFormat={tickFormat} gameSpeed={gameSpeed} />}
    >
      {children}
    </HeaderInfoCard>
  );
}

export function HeaderTimeCardContent({
  gameTick,
  tickFormat,
  gameSpeed,
}: Omit<HeaderTimeBarProps, "children" | "mode">) {
  return (
    <HoverCardSection title="Time" accent="brand">
      <div className="flex justify-between text-xs">
        <span className="text-subtle">Current</span>
        <span className="text-brand font-mono tabular-nums font-bold">
          {formatByMode(gameTick, tickFormat)}
        </span>
      </div>
      <div className="flex justify-between text-xs">
        <span className="text-subtle">Playtime</span>
        <span className="text-brand font-mono tabular-nums">
          {formatDuration(gameTick)}
        </span>
      </div>
      <div className="flex justify-between text-xs">
        <span className="text-subtle">Game Speed</span>
        <span className="text-success font-mono">{gameSpeed}x</span>
      </div>
      {/* C-009: paused status removed — see BUG-086. */}
      <p className="text-[11px] text-muted-label pt-1.5 border-t border-muted-label/20 leading-relaxed">
        Each tick advances all building production, consumption, and event
        timers. Higher speed = more ticks per second.
      </p>
    </HoverCardSection>
  );
}
