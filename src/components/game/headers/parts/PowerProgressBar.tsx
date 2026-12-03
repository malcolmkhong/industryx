/**
 * PowerProgressBar — Phase 5 of the UI design review, reshaped by the
 * header UI fix plan (P1-3).
 *
 * A 4px power-coverage line that sits inside the bottom edge of the
 * Power stat pill (the pill must be `relative`). It surfaces power
 * supply vs demand at a glance, color-coded by tier (success ≥ 80%,
 * warning ≥ 50%, danger below).
 *
 * The track uses a translucent `bg-muted-label/20` so an empty bar no
 * longer reads as "full" or as a slider. Exposed to assistive tech as a
 * `role="meter"` with min / max / now values.
 *
 *   <PowerProgressBar percent={powerPercent} />
 */
"use client";

import { cn } from "@/lib/utils";

export interface PowerProgressBarProps {
  percent: number;
  /** Override positioning (default: absolute line inside the pill). */
  className?: string;
}

/**
 * Tier thresholds (in percent).
 *
 * Locked to the same constants the legacy factory telemetry used;
 * the header HUD is the player-facing mirror of the power panel, so
 * the two must agree on the cutoff colors.
 */
const SUCCESS_THRESHOLD = 80;
const WARNING_THRESHOLD = 50;

function tierClass(percent: number): string {
  if (percent >= SUCCESS_THRESHOLD) return "bg-success";
  if (percent >= WARNING_THRESHOLD) return "bg-warning";
  return "bg-danger";
}

export function PowerProgressBar({ percent, className }: PowerProgressBarProps) {
  const clamped = Math.max(0, Math.min(100, percent));
  const rounded = Math.round(clamped);
  return (
    <span
      role="meter"
      aria-label="Power supply coverage"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={rounded}
      aria-valuetext={`${rounded}% of demand covered`}
      className={cn(
        "absolute block inset-x-2 bottom-0.5 h-1 bg-muted-label/20 rounded-full overflow-hidden pointer-events-none",
        className,
      )}
    >
      <span
        className={`block h-full rounded-full motion-safe:transition-all duration-500 ${tierClass(clamped)}`}
        style={{ width: `${clamped}%` }}
      />
    </span>
  );
}
