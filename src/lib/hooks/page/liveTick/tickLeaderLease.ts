/**
 * Cross-tab leader lease for the live server tick (time audit T12).
 *
 * Only one tab per browser should poll `/api/game/state/live-tick`. The
 * previous election stood down on any "claim" message and re-claimed only
 * on window focus, so a hidden or closed leader could leave no tab
 * polling. This lease fixes that:
 *
 *   - The leader broadcasts a heartbeat every `renewMs`.
 *   - Followers remember when they last heard a heartbeat, on their OWN
 *     monotonic clock (no cross-tab timestamp comparison), and take over
 *     once `leaseMs` passes without one (leader closed, crashed, frozen).
 *   - A visible tab takes over from a hidden leader, so the tab the
 *     player is looking at is the one that polls.
 *   - `pagehide` (and `stop()`) broadcast a release so followers take
 *     over immediately instead of waiting for the lease to lapse.
 *   - Two leaders (claim race, network partition of a frozen tab) resolve
 *     deterministically: visible beats hidden, then the lower tab id wins.
 *
 * Without BroadcastChannel (SSR, old browsers) the tab is always leader.
 */

export const TICK_LEADER_CHANNEL = "industryx-tick-leader";
export const TICK_LEADER_RENEW_MS = 5_000;
export const TICK_LEADER_LEASE_MS = 15_000;
/** Wait this long for an incumbent's answer before claiming on start. */
export const TICK_LEADER_PROBE_MS = 300;

type LeaseMessage =
  | { type: "hello"; id: string }
  | { type: "heartbeat"; id: string; visible: boolean }
  | { type: "release"; id: string };

/** Minimal BroadcastChannel surface, injectable for tests. */
export interface LeaseChannel {
  postMessage(message: unknown): void;
  close(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
}

export interface TickLeaderLeaseOptions {
  channelName?: string;
  renewMs?: number;
  leaseMs?: number;
  probeMs?: number;
  /** Monotonic clock. Defaults to `performance.now()`. */
  now?: () => number;
  /** Channel factory. Defaults to `BroadcastChannel` when available. */
  createChannel?: (name: string) => LeaseChannel | null;
  /** Visibility source. Defaults to `document.visibilityState`. */
  isVisible?: () => boolean;
  /** Event target for visibilitychange / pagehide. Defaults to window+document. */
  target?: {
    addEventListener: (type: string, fn: () => void) => void;
    removeEventListener: (type: string, fn: () => void) => void;
  } | null;
  /** Called whenever this tab gains or loses leadership. */
  onChange?: (isLeader: boolean) => void;
  /** Unique id for this tab (tests). */
  id?: string;
}

export interface TickLeaderLease {
  isLeader(): boolean;
  stop(): void;
}

function defaultNow(): number {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function defaultCreateChannel(name: string): LeaseChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(name) as unknown as LeaseChannel;
  } catch {
    return null;
  }
}

function defaultIsVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

let fallbackIdCounter = 0;
function createTabId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // fall through
  }
  fallbackIdCounter += 1;
  return `tab-${defaultNow().toString(36)}-${fallbackIdCounter}`;
}

function isLeaseMessage(value: unknown): value is LeaseMessage {
  if (!value || typeof value !== "object") return false;
  const m = value as { type?: unknown; id?: unknown };
  return (
    typeof m.id === "string" &&
    (m.type === "hello" || m.type === "heartbeat" || m.type === "release")
  );
}

export function startTickLeaderLease(
  options: TickLeaderLeaseOptions = {},
): TickLeaderLease {
  const renewMs = options.renewMs ?? TICK_LEADER_RENEW_MS;
  const leaseMs = options.leaseMs ?? TICK_LEADER_LEASE_MS;
  const probeMs = options.probeMs ?? TICK_LEADER_PROBE_MS;
  const now = options.now ?? defaultNow;
  const isVisible = options.isVisible ?? defaultIsVisible;
  const id = options.id ?? createTabId();
  const channel = (options.createChannel ?? defaultCreateChannel)(
    options.channelName ?? TICK_LEADER_CHANNEL,
  );

  // No channel → single-tab mode: always leader, nothing to coordinate.
  if (!channel) {
    options.onChange?.(true);
    return { isLeader: () => true, stop: () => {} };
  }

  let stopped = false;
  let leader = false;
  let knownLeaderId: string | null = null;
  let knownLeaderVisible = false;
  let lastHeardAt = -Infinity;
  let probing = true;

  const post = (message: LeaseMessage): void => {
    if (stopped) return;
    try {
      channel.postMessage(message);
    } catch {
      // best-effort; a closed channel just means no peers
    }
  };

  const setLeader = (next: boolean): void => {
    if (leader === next) return;
    leader = next;
    options.onChange?.(next);
  };

  const heartbeat = (): void => {
    post({ type: "heartbeat", id, visible: isVisible() });
  };

  const claim = (): void => {
    if (stopped) return;
    probing = false;
    knownLeaderId = id;
    setLeader(true);
    heartbeat();
  };

  const followerShouldClaim = (): boolean => {
    if (knownLeaderId === null) return true;
    if (now() - lastHeardAt > leaseMs) return true;
    return isVisible() && !knownLeaderVisible;
  };

  const onMessage = (event: { data: unknown }): void => {
    if (stopped) return;
    const msg = event.data;
    if (!isLeaseMessage(msg) || msg.id === id) return;

    if (msg.type === "hello") {
      // A new tab is probing for an incumbent: answer right away.
      if (leader) heartbeat();
      return;
    }

    if (msg.type === "release") {
      if (knownLeaderId === msg.id) {
        knownLeaderId = null;
        knownLeaderVisible = false;
        if (!leader) claim();
      }
      return;
    }

    // heartbeat
    if (leader) {
      const meVisible = isVisible();
      const otherWins =
        msg.visible !== meVisible ? msg.visible : msg.id < id;
      if (!otherWins) {
        // Re-assert so the other leader sees us and stands down.
        heartbeat();
        return;
      }
      setLeader(false);
    }
    knownLeaderId = msg.id;
    knownLeaderVisible = msg.visible;
    lastHeardAt = now();
    probing = false;
    // A visible follower takes over from a hidden leader.
    if (isVisible() && !msg.visible) claim();
  };
  channel.onmessage = onMessage;

  const renewTimer = setInterval(() => {
    if (stopped) return;
    if (leader) {
      heartbeat();
      return;
    }
    if (!probing && followerShouldClaim()) claim();
  }, renewMs);

  const probeTimer = setTimeout(() => {
    if (stopped || !probing) return;
    probing = false;
    if (followerShouldClaim()) claim();
  }, probeMs);

  const target =
    options.target !== undefined
      ? options.target
      : typeof window !== "undefined"
        ? window
        : null;
  const docTarget =
    options.target !== undefined
      ? options.target
      : typeof document !== "undefined"
        ? document
        : null;

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (leader) {
      // Tell followers our new visibility: a hidden leader lets a
      // visible follower take over right away.
      heartbeat();
      return;
    }
    if (!probing && followerShouldClaim()) claim();
  };

  const onPageHide = (): void => {
    if (leader) post({ type: "release", id });
    knownLeaderId = null;
    setLeader(false);
    // If the page is restored from the back/forward cache, the renew
    // timer re-claims (no known leader) or follows the new leader.
  };

  docTarget?.addEventListener("visibilitychange", onVisibilityChange);
  target?.addEventListener("pagehide", onPageHide);

  post({ type: "hello", id });

  return {
    isLeader: () => !stopped && leader,
    stop: () => {
      if (stopped) return;
      if (leader) post({ type: "release", id });
      stopped = true;
      leader = false;
      clearInterval(renewTimer);
      clearTimeout(probeTimer);
      docTarget?.removeEventListener("visibilitychange", onVisibilityChange);
      target?.removeEventListener("pagehide", onPageHide);
      channel.onmessage = null;
      try {
        channel.close();
      } catch {
        // best-effort
      }
    },
  };
}
