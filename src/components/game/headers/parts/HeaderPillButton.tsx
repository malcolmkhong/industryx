/**
 * HeaderPillButton — Phase 5 of the UI design review.
 *
 * A pill-style header button used for the "Sign In" / "Bind Account"
 * actions. Same shape, two labels. The pill border uses
 * `border-brand/30` so it stands out from the icon-only Toolbar
 * buttons but stays in the same visual family. Height matches the
 * other header controls (h-8).
 *
 * Forwards its ref and extra DOM props so it can be an `asChild`
 * trigger (e.g. the guest "Bind Account" detail card).
 *
 * Phase 1.4: the color transition is gated on `motion-safe:` so the
 * pill honors prefers-reduced-motion.
 */
"use client";

import type { ComponentPropsWithRef, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface HeaderPillButtonProps
  extends Omit<ComponentPropsWithRef<"button">, "onClick" | "children"> {
  /** Icon to render before the label (e.g. lucide <LogIn>). */
  icon?: ReactNode;
  /** Visible label. Short, one or two words. */
  label: string;
  onClick: () => void;
  /** Optional aria-label override. Defaults to the visible label. */
  ariaLabel?: string;
}

export function HeaderPillButton({
  icon,
  label,
  onClick,
  ariaLabel,
  className,
  ...rest
}: HeaderPillButtonProps) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn(
        "h-8 px-3 gap-1 text-xs text-brand hover:text-brand border border-brand/30 hover:border-brand/40 hover:bg-brand/10 rounded-lg motion-safe:transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 focus-visible:ring-offset-background",
        className,
      )}
      onClick={onClick}
      aria-label={ariaLabel ?? label}
      {...rest}
    >
      {icon}
      {label}
    </Button>
  );
}
