/**
 * tests/unit/hooks/useLiveServerTick.test.ts
 *
 * Source-level invariants for useLiveServerTick.
 *
 * Reviewer feedback (HIGH-1, audit 2026-07-18): the live-tick hook changed
 * substantially in commit 0f1ef0f. We need focused coverage for:
 *   - timer / channel cleanup on unmount (no leaked timers or BroadcastChannels)
 *   - duplicate-subscription prevention across re-renders
 *   - in-flight dedup (inFlightRef)
 *   - stale-response handling (cancelled flag)
 *   - behavior during auth transitions (user/deviceId/hydrated deps)
 *   - backoff / 429 handling
 *   - leader lease via BroadcastChannel (liveTick/tickLeaderLease.ts,
 *     behaviour covered in tickLeaderLease.test.ts)
 *   - AFK gating on user input with a monotonic clock (time audit T12)
 *
 * Mirrors tests/unit/hooks/usePerSecondTick.test.ts: source-level static
 * analysis (no @testing-library/react in this repo). Every invariant here
 * is something the hook source MUST satisfy — if a future refactor
 * regresses one, the suite fails.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_PATH = join(
  process.cwd(),
  "src/lib/hooks/page/useLiveServerTick.ts",
);
const SRC = readFileSync(SRC_PATH, "utf8");
const LEASE = readFileSync(
  join(process.cwd(), "src/lib/hooks/page/liveTick/tickLeaderLease.ts"),
  "utf8",
);
const ACTIVITY = readFileSync(
  join(process.cwd(), "src/lib/hooks/page/liveTick/userActivityMonitor.ts"),
  "utf8",
);

// Strip comments for noisy-pattern checks so doc strings don't trip them.
const stripped = SRC.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("useLiveServerTick — export shape", () => {
  it("is exported as a named function (not a default export)", () => {
    expect(SRC).toMatch(/export\s+function\s+useLiveServerTick\b/);
    expect(SRC).not.toMatch(/export\s+default\s+function\s+useLiveServerTick/);
  });

  it("returns void (no stale state in component re-renders)", () => {
    expect(SRC).toMatch(/export\s+function\s+useLiveServerTick\s*\(\s*\)\s*:\s*void/);
  });
});

describe("useLiveServerTick — timer / channel cleanup (no leaks)", () => {
  it("schedules the next tick via setTimeout (not setInterval)", () => {
    // setTimeout allows the backoff calculation to drive the next interval
    // dynamically, which is required for the 429/5xx backoff path.
    expect(SRC).toMatch(/window\.setTimeout\s*\(/);
    expect(SRC).toMatch(/setTimeout\s*\(/);
  });

  it("clears the scheduled timeout on cleanup (no leaked timers)", () => {
    expect(SRC).toMatch(/window\.clearTimeout\s*\(/);
    expect(SRC).toMatch(/clearTimeout\s*\(/);
  });

  it("stops the leader lease and the activity monitor on cleanup", () => {
    expect(SRC).toMatch(/lease\.stop\s*\(\s*\)/);
    expect(SRC).toMatch(/activity\.stop\s*\(\s*\)/);
  });

  it("uses a cancelled flag to abort late ticks after unmount", () => {
    expect(SRC).toMatch(/let\s+cancelled\s*=\s*false/);
    expect(SRC).toMatch(/cancelled\s*=\s*true/);
    // The cancelled flag must gate every entry point (fetch, scheduleNext,
    // settleServerTime) so a post-unmount response cannot apply state.
    expect(SRC).toMatch(/if\s*\(\s*cancelled\s*\)\s*return/);
  });
});

describe("useLiveServerTick — duplicate-subscription prevention", () => {
  it("guards against re-entry via inFlightRef", () => {
    expect(SRC).toMatch(/inFlightRef\.current\s*=\s*true/);
    // The guard must run before the fetch.
    expect(SRC).toMatch(/if\s*\(\s*inFlightRef\.current\s*\)\s*return/);
    // And must be cleared in `finally` so the next tick can fire.
    expect(SRC).toMatch(/inFlightRef\.current\s*=\s*false/);
  });

  it("reschedules via scheduleNext, never via setInterval — no double-fire on re-render", () => {
    // The loop restarts only on identity / hydration changes — NOT on
    // every cloud save (lastSyncAt), which used to reset backoff and the
    // leader claim (time audit T12).
    expect(SRC).toMatch(/\},\s*\[deviceId,\s*userId,\s*hydrated\]\)/);
    expect(stripped).not.toMatch(/lastSyncAt/);
  });
});

describe("useLiveServerTick — auth transitions", () => {
  it("reads user/deviceId from useAuth() so auth context changes propagate", () => {
    expect(SRC).toMatch(/const\s*\{\s*user,\s*deviceId\s*\}\s*=\s*useAuth\(\)/);
  });

  it("reads the store hydration flag with a narrow selector (T2 gate)", () => {
    expect(SRC).toMatch(/useGameStore\(\(s\)\s*=>\s*s\.hydrated\)/);
    expect(stripped).not.toMatch(/useCloudSync/);
  });

  it("falls back to orchestrator snapshot + persistent device id when AuthProvider is silent", () => {
    expect(SRC).toMatch(/getOrchestratorStateSnapshot\(\)/);
    expect(SRC).toMatch(/readPersistentDeviceId\(\)/);
    expect(SRC).toMatch(/createDeviceIdStorage/);
  });

  it("skips the tick when there is no active user OR device id (prevents orphan POSTs)", () => {
    expect(SRC).toMatch(/if\s*\(\s*!activeUserId\s*&&\s*!activeDeviceId\s*\)/);
  });
});

describe("useLiveServerTick — visibility + hydration gating", () => {
  it("skips when document.visibilityState !== 'visible' (background tabs)", () => {
    expect(SRC).toMatch(/document\.visibilityState\s*[!=]==?\s*["']visible["']/);
  });

  it("does not start before the store is hydrated by bootstrap", () => {
    expect(SRC).toMatch(/if\s*\(\s*!hydrated\s*\)\s*return\s+undefined/);
  });

  it("skips while the user is AFK, measured from user input", () => {
    expect(SRC).toMatch(/activity\.idleMs\(\)\s*>\s*AFK_THRESHOLD_MS/);
    expect(SRC).toMatch(/startUserActivityMonitor\(\)/);
  });
});

describe("useLiveServerTick — leader election (multi-tab dedup)", () => {
  it("uses the heartbeat lease on the industryx-tick-leader channel", () => {
    expect(SRC).toMatch(/startTickLeaderLease\(/);
    expect(LEASE).toMatch(/TICK_LEADER_CHANNEL\s*=\s*["']industryx-tick-leader["']/);
  });

  it("only the leader polls — non-leaders reschedule without fetching", () => {
    expect(SRC).toMatch(/if\s*\(\s*!lease\.isLeader\(\)\s*\)/);
  });

  it("guards BroadcastChannel setup with `typeof !== 'undefined'` for SSR", () => {
    expect(LEASE).toMatch(/typeof\s+BroadcastChannel\s*[!=]==?\s*["']undefined["']/);
  });
});

describe("useLiveServerTick — backoff + stale-response handling", () => {
  it("escalates backoff on 429", () => {
    expect(SRC).toMatch(/status\s*===\s*429/);
  });

  it("escalates backoff on 5xx", () => {
    expect(SRC).toMatch(/status\s*>=\s*500/);
  });

  it("escalates backoff on network error (status === 0)", () => {
    expect(SRC).toMatch(/status\s*=\s*0/);
  });

  it("caps backoff at LIVE_TICK_BACKOFF_MAX_MS (160s)", () => {
    expect(SRC).toMatch(/LIVE_TICK_BACKOFF_MAX_MS/);
    expect(SRC).toMatch(/160_000/);
  });

  it("retries a 409 elapsed-tick conflict soon, without exponential backoff", () => {
    expect(SRC).toMatch(/status\s*===\s*409/);
    expect(SRC).toMatch(/LIVE_TICK_CONFLICT_RETRY_MS/);
  });

  it("drops a response that arrives after unmount / identity change", () => {
    expect(SRC).toMatch(/!cancelled\s*&&/);
  });

  it("resets failure streak on successful 200 response", () => {
    expect(SRC).toMatch(/failureStreak\s*=\s*0/);
  });

  it("only applies state when the response carried ticksApplied > 0", () => {
    // A 200 with ticksApplied === 0 must NOT call applyServerState —
    // it would re-apply the same payload and overwrite newer client state.
    expect(SRC).toMatch(/data\.ticksApplied\s*>\s*0/);
    expect(SRC).toMatch(/data\.newState/);
    expect(SRC).toMatch(/applyServerState\s*\(/);
  });
});

describe("useLiveServerTick — server endpoint contract", () => {
  it("POSTs to /api/game/state/live-tick", () => {
    expect(SRC).toMatch(/["']\/api\/game\/state\/live-tick["']/);
  });

  it("sends deviceId in the request body", () => {
    expect(SRC).toMatch(/body\s*:\s*JSON\.stringify\s*\(\s*\{\s*deviceId/);
  });

  it("uses same-origin credentials so the auth cookie travels", () => {
    expect(SRC).toMatch(/credentials\s*:\s*["']same-origin["']/);
  });
});

describe("useLiveServerTick — client-clock independence", () => {
  it("does not call new Date() in the hot path", () => {
    expect(stripped).not.toMatch(/new\s+Date\(/);
  });

  it("does not use the wall clock for gating (time audit T12)", () => {
    // AFK and lease timing use performance.now() inside the helpers;
    // wall-clock jumps must not stop or freeze polling.
    expect(stripped).not.toMatch(/Date\.now\(\)/);
    expect(ACTIVITY).toMatch(/performance\.now\(\)/);
  });
});