/**
 * StatBadge — Phase 2 of the UI design review, wired by the header UI
 * fix plan (P1-2, P2-4).
 *
 * One of the four stat pills in the header (money, power, RP, CP).
 * Encapsulates the shared shape: `inline-flex items-center gap-1.5 h-8
 * bg-card rounded-lg border border-brand/20` + icon + value. The
 * matching detail card is rendered by the consumer (data varies too
 * much across stat types to extract).
 *
 * Visual contract:
 *   - All stats share the same height (h-8), padding, and border treatment.
 *   - Icon sits in a muted-label container, vertically centered.
 *   - Value text is mono + tabular-nums (digits don't jitter as they
 *     tick), color-coded by the variant prop.
 *   - Unit suffixes ($ / MW / RP / CP) are passed inside `value` as
 *     `text-muted-label text-xs` spans.
 *
 * Rendered as an inline-flex `<span>` so it is valid inside a mobile tap
 * `<button>`. The badge forwards its ref and any extra DOM props so it can be used
 * as an `asChild` trigger (HoverCard / Popover) and made keyboard
 * focusable (`tabIndex={0}`) on desktop. On mobile the consumer wraps it
 * in a 44px `<button>` that is the tap target.
 *
 * Phase 1 invariant: this component uses `text-muted-label` for the icon,
 * `text-success` / `text-warning` / `text-danger` for the value, and no
 * hardcoded colors.
 */
"use client";

import { type ComponentPropsWithRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type StatBadgeVariant =
  | "neutral"
  | "success"
  | "warning"
  | "danger"
  | "premium"
  | "research";

export interface StatBadgeProps {
  /** Icon (ReactNode) already wrapped with the muted-label color. */
  icon: ReactNode;
  /** Visible value, e.g. `$1,234` or `42 RP`. */
  value: ReactNode;
  /** Semantic color for the value text. Default: subtle. */
  variant?: StatBadgeVariant;
  /** Optional modifier classNames (e.g. money-glow, warning-pulse). */
  pulseClassName?: string;
  /** Additional className on the outer wrapper. */
  className?: string;
  /** Accessible name for the whole pill (value + unit in words). */
  ariaLabel?: string;
  /** Optional inline slot rendered after the value (e.g. payout button). */
  children?: ReactNode;
  /** Value text size: `sm` desktop, `xs` mobile. */
  valueSize?: "sm" | "xs";
}

type StatBadgeDomProps = Omit<
  ComponentPropsWithRef<"span">,
  keyof StatBadgeProps | "aria-label"
>;

const VARIANT_VALUE: Record<StatBadgeVariant, string> = {
  neutral: "text-subtle",
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
  premium: "text-premium",
  research: "text-research",
};

const VALUE_TEXT_SIZE: Record<"sm" | "xs", string> = {
  sm: "text-sm",
  xs: "text-xs",
};

const BASE =
  "inline-flex items-center gap-1.5 h-8 shrink-0 bg-card rounded-lg px-2.5 border border-brand/20 cursor-default whitespace-nowrap";

export function StatBadge({
  icon,
  value,
  variant = "neutral",
  pulseClassName,
  className,
  ariaLabel,
  valueSize = "sm",
  children,
  ...rest
}: StatBadgeProps & StatBadgeDomProps) {
  return (
    <span
      role={ariaLabel ? "group" : undefined}
      aria-label={ariaLabel}
      className={cn(BASE, pulseClassName, className)}
      {...rest}
    >
      <span
        className="text-muted-label inline-flex items-center shrink-0"
        aria-hidden="true"
      >
        {icon}
      </span>
      <span
        className={`${VARIANT_VALUE[variant]} font-mono tabular-nums leading-none ${VALUE_TEXT_SIZE[valueSize]}`}
      >
        {value}
      </span>
      {children}
    </span>
  );
}
