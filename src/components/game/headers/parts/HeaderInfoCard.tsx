/**
 * HeaderInfoCard — header UI fix plan (P2-4).
 *
 * One wrapper for every "detail card" attached to a header chip or
 * pill. Desktop opens it on hover / keyboard focus (Radix HoverCard);
 * mobile opens it on tap (Radix Popover) because hover cards never open
 * on touch devices.
 *
 * The trigger is passed as `children` and rendered with `asChild`, so it
 * must be a single element that forwards its ref and DOM props (a native
 * element, or a part that spreads `...rest`).
 */
"use client";

import { type ReactNode } from "react";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@/components/ui/hover-card";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type HeaderInfoCardMode = "hover" | "tap";

export interface HeaderInfoCardProps {
  /** "hover" (desktop, default) or "tap" (mobile). */
  mode?: HeaderInfoCardMode;
  /** The trigger element (rendered with `asChild`). */
  children: ReactNode;
  /** The card body. */
  content: ReactNode;
  /** Width / accent border classes for the card. */
  contentClassName?: string;
  align?: "start" | "center" | "end";
  /** Hover open delay in ms (desktop only). */
  openDelay?: number;
}

const BASE_CONTENT = "bg-card p-0 overflow-hidden";

export function HeaderInfoCard({
  mode = "hover",
  children,
  content,
  contentClassName = "w-64 border-brand/30",
  align = "center",
  openDelay = 200,
}: HeaderInfoCardProps) {
  if (mode === "tap") {
    return (
      <Popover>
        <PopoverTrigger asChild>{children}</PopoverTrigger>
        <PopoverContent
          side="bottom"
          align={align}
          collisionPadding={8}
          className={cn(BASE_CONTENT, contentClassName)}
        >
          {content}
        </PopoverContent>
      </Popover>
    );
  }

  return (
    <HoverCard openDelay={openDelay} closeDelay={100}>
      <HoverCardTrigger asChild>{children}</HoverCardTrigger>
      <HoverCardContent
        side="bottom"
        align={align}
        className={cn(BASE_CONTENT, contentClassName)}
      >
        {content}
      </HoverCardContent>
    </HoverCard>
  );
}
