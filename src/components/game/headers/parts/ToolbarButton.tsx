/**
 * ToolbarButton — Phase 2 of the UI design review, wired by the header
 * UI fix plan (P3: all header icon buttons h-8 w-8).
 *
 * Uniform icon-only button used in the right-control region of the header.
 * Wraps the `Button` primitive with an opinionated focus ring, hover
 * affordance, and accessibility label. Supports an optional badge that
 * renders in the top-right corner (e.g. notification count).
 *
 * Visual contract:
 *   - h-8 w-8 ghost button with `text-subtle → text-brand` hover
 *     (`size="touch"` = 44×44 for the mobile header).
 *   - Focus ring: `focus-visible:ring-2 focus-visible:ring-brand`.
 *   - Optional badge: count or short text, centered in the top-right,
 *     `text-background` on the semantic badge color.
 *
 * Forwards its ref and extra DOM props so it can be an `asChild` trigger
 * (DropdownMenu / HoverCard / Popover).
 *
 * Phase 1.4 (motion-safe:) is applied to the badge ring transition.
 */
"use client";

import {
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface ToolbarButtonProps
  extends Omit<ComponentPropsWithRef<"button">, "onClick" | "children"> {
  /** Lucide icon (or any ReactNode) rendered inside the button. */
  icon: ReactNode;
  /** Required for screen readers. */
  ariaLabel: string;
  /** Optional click handler. Pass null to render a read-only trigger. */
  onClick?: ((e: MouseEvent<HTMLButtonElement>) => void) | null;
  /** Disabled state — disables both click and visual focus. */
  disabled?: boolean;
  /** Optional badge content (number or short string). */
  badge?: ReactNode;
  /** Optional accent color for the badge (semantic). */
  badgeClassName?: string;
  /** Additional className on the button. */
  className?: string;
  /** `default` = h-8 w-8 desktop, `touch` = 44×44 mobile target. */
  size?: "default" | "touch";
}

export function ToolbarButton({
  icon,
  ariaLabel,
  onClick,
  disabled,
  badge,
  badgeClassName,
  className,
  size = "default",
  ...rest
}: ToolbarButtonProps) {
  return (
    <Button
      variant="ghost"
      size="sm"
      aria-label={ariaLabel}
      onClick={onClick ?? undefined}
      disabled={disabled}
      className={cn(
        "relative p-0 text-subtle hover:text-brand hover:bg-brand/10 focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        size === "touch" ? "h-11 w-11 min-h-11 min-w-11" : "h-8 w-8",
        className,
      )}
      {...rest}
    >
      {icon}
      {badge != null && (
        <span
          aria-hidden="true"
          className={cn(
            "absolute -top-0.5 -right-0.5 h-4 min-w-4 rounded-full text-[11px] leading-none font-bold text-background flex items-center justify-center px-1 motion-safe:transition-colors",
            badgeClassName ?? "bg-brand",
          )}
        >
          {badge}
        </span>
      )}
    </Button>
  );
}
