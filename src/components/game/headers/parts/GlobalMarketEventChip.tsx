"use client";

/**
 * GlobalMarketEventChip — header notice for the active GLOBAL market event
 * (shared by all players, already applied server-side to market quotes).
 * Reuses ActiveEventChip's visuals; the countdown runs on the monotonic
 * clock from the server's `remainingMs` (see clientGlobalMarketEvent.ts).
 * Renders nothing when no event is active or once the countdown ends.
 */
import { useSyncExternalStore } from "react";
import { ActiveEventChip } from "@/components/game/headers/parts/ActiveEventChip";
import type { HeaderInfoCardMode } from "@/components/game/headers/parts/HeaderInfoCard";
import {
  getActiveGlobalMarketEvent,
  globalMarketEventRemainingSeconds,
  globalMarketEventToChipEvent,
  subscribeActiveGlobalMarketEvent,
} from "@/lib/game/market/globalEvents/clientGlobalMarketEvent";
function getNoEvent(): null {
  return null;
}

function getNoRemaining(): null {
  return null;
}

/** Notify once per second while the tab is visible (display only). */
function subscribeEverySecond(onChange: () => void): () => void {
  const id = window.setInterval(() => {
    if (document.visibilityState === "visible") onChange();
  }, 1000);
  return () => window.clearInterval(id);
}

export function GlobalMarketEventChip({ mode = "hover" }: { mode?: HeaderInfoCardMode }) {
  const event = useSyncExternalStore(
    subscribeActiveGlobalMarketEvent,
    getActiveGlobalMarketEvent,
    getNoEvent,
  );
  if (event === null) return null;
  return <GlobalMarketEventChipInner mode={mode} event={event} />;
}

function GlobalMarketEventChipInner({
  mode,
  event,
}: {
  mode: HeaderInfoCardMode;
  event: NonNullable<ReturnType<typeof getActiveGlobalMarketEvent>>;
}) {
  // Per-second re-render only while an event is shown. The monotonic clock
  // is read through an external-store snapshot (whole seconds, so it is
  // stable between reads) rather than during render.
  const remaining = useSyncExternalStore(
    subscribeEverySecond,
    () => Math.ceil(globalMarketEventRemainingSeconds(event, performance.now())),
    getNoRemaining,
  );
  if (remaining === null || remaining <= 0) return null;
  return (
    <ActiveEventChip
      event={globalMarketEventToChipEvent(event, remaining)}
      mode={mode}
    />
  );
}
