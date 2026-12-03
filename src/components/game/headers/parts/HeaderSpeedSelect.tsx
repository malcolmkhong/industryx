/**
 * HeaderSpeedSelect — Phase 5 of the UI design review, wired by the
 * header UI fix plan (P2-5).
 *
 * The 4-button segmented control for game speed (1x / 2x / 5x /
 * 10x). One selected button highlights in brand color, the
 * rest are subtle. The selected state is exposed to assistive tech via
 * `aria-pressed`. The pause button was removed in C-009 (see
 * BUG-086) so this is a 4-option selector.
 *
 *   <HeaderSpeedSelect
 *     options={SPEED_OPTIONS}
 *     value={gameSpeed}
 *     onChange={setGameSpeed}
 *   />
 *
 * `size="touch"` renders 44×44 buttons for the mobile header.
 */
"use client";

import { Button } from "@/components/ui/button";

export interface HeaderSpeedSelectProps<T extends number> {
  /** Available speed values, e.g. `[1, 2, 5, 10] as const`. */
  options: readonly T[];
  /** Currently active speed. */
  value: T;
  /** Called when the player picks a different speed. */
  onChange: (next: T) => void;
  /** `default` = h-8 desktop control, `touch` = 44px mobile targets. */
  size?: "default" | "touch";
}

const SIZE_CLASS: Record<"default" | "touch", string> = {
  default: "h-8 px-2",
  touch: "h-11 w-11 min-h-11 min-w-11 px-0",
};

export function HeaderSpeedSelect<T extends number>({
  options,
  value,
  onChange,
  size = "default",
}: HeaderSpeedSelectProps<T>) {
  return (
    <div
      role="group"
      aria-label="Game speed"
      className="flex items-center shrink-0 bg-card rounded-lg border border-brand/20 overflow-hidden"
    >
      {options.map((speed) => {
        const isActive = value === speed;
        return (
          <Button
            key={speed}
            variant="ghost"
            size="sm"
            className={`${SIZE_CLASS[size]} rounded-none text-xs font-mono motion-safe:transition-colors focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-inset ${
              isActive
                ? "text-brand bg-brand/20"
                : "text-subtle hover:text-brand"
            }`}
            onClick={() => onChange(speed)}
            aria-label={`Set game speed to ${speed}x`}
            aria-pressed={isActive}
          >
            {speed}x
          </Button>
        );
      })}
    </div>
  );
}
