// Server-side research progress + completion (SERVER_TIME_AUDIT T13).
//
// Ported from the removed client tick (`src/lib/game/actions/gameTick.ts`,
// deleted in 7aa6459c; research block at L280-308 of 7aa6459c~1). Rules:
//
//   if activeResearch:
//     node = research definition (server config `game_config_research`,
//            the client used the static RESEARCH_TREE mirror)
//     researchSpeed = cache.eventResearch * (1 + cache.researchBonus)
//     researchProgress += researchSpeed
//     if researchProgress >= node.timeRequired:
//       completedResearch.push(activeResearch)
//       activeResearch = null; researchProgress = 0   (overshoot discarded)
//       researchPoints += floor(node.cost * balance.rp.completionRefundRatio)
//       stats.researchCompleted += 1
//
// Research effects / unlocks are NOT stored separately: every consumer
// (multiplier cache via the modifier registry, building unlocks,
// automation unlocks) derives them from `completedResearch`, so pushing
// the id is the complete server-side effect — the next tick's
// `buildMultipliersServer` picks it up, exactly like the client did.
//
// Exactly-once: completion clears `activeResearch` in the same step that
// appends to `completedResearch`, so a later tick / settlement can never
// complete (or refund) the same research again. As a hard guard against a
// corrupt row, an active id that is already in `completedResearch` is
// cleared without a second refund or stat increment.
//
// Research queue (server-only, see `promoteQueueHead`): whenever no
// research is active after the step above, the head of `researchQueue` is
// promoted into `activeResearch` (progress 0, RP already paid at enqueue).
//
// Client-only side effects (sound, "Research complete" notification) are
// presentation and intentionally not ported.

import type { ServerGameData } from "../../../shared/types/types";
import type { GameConfig } from "../../../config/config";
import type { MultiplierCache } from "../../productionCalculator";
import { getBalance } from "../../../config/balance/balanceConfig";

export interface ResearchTickPatch {
  activeResearch: string | null;
  researchProgress: number;
  completedResearch: string[];
  researchPoints: number;
  researchCompletedStat: number;
  /** Id completed on this tick (null when none). */
  completedId: string | null;
  /** Research queue after this tick (head removed when promoted). */
  researchQueue: string[];
  /** Queue head promoted into `activeResearch` on this tick (null when none). */
  promotedId: string | null;
  /** Queue entries dropped (and refunded) because they could not start. */
  droppedFromQueue: string[];
}

type ResearchDef = GameConfig["research"][number];

function fail(message: string): never {
  throw new RangeError(`[researchProgress] ${message}`);
}

function requireFinite(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`${name} must be a finite number, got ${String(value)}`);
  }
  return value;
}

/** Per-tick research speed — same formula as the client tick. */
export function computeResearchSpeed(
  cache: Pick<MultiplierCache, "eventResearch" | "researchBonus">,
): number {
  return requireFinite(
    "researchSpeed",
    cache.eventResearch * (1 + cache.researchBonus),
  );
}

/** RP refunded on completion — same formula as the client tick. */
export function computeCompletionRefund(cost: number, refundRatio: number): number {
  const c = requireFinite("research cost", cost);
  const r = requireFinite("rp.completionRefundRatio", refundRatio);
  if (c < 0) fail(`research cost must be >= 0, got ${c}`);
  if (r < 0 || r > 1) fail(`rp.completionRefundRatio must be in [0, 1], got ${r}`);
  return Math.floor(c * r);
}

function readQueue(state: ServerGameData): string[] {
  const queue = (state as Partial<ServerGameData>).researchQueue;
  // Legacy rows without the field behave like an empty queue.
  if (queue === undefined) return [];
  if (!Array.isArray(queue) || queue.some((id) => typeof id !== "string")) {
    fail("researchQueue must be an array of research ids");
  }
  return queue;
}

/**
 * Queue promotion (server-owned; the queue did not exist in the old client
 * tick). Runs when there is no active research — right after a completion
 * on the same tick, or when the player queued research while idle / after
 * cancelling. The queue head becomes `activeResearch` with progress 0.
 *
 * RP was paid when the entry was enqueued (add_research_to_queue), so
 * promotion charges nothing. A head that can not start — unknown to the
 * server config, already completed (e.g. it was also started directly), or
 * with a prerequisite that is not completed (its queued prereq was
 * removed) — is dropped and its enqueue cost refunded, exactly like
 * remove_research_from_queue; the next entry is tried.
 *
 * Exactly-once: the promoted id leaves the queue in the same patch that
 * makes it active, so later ticks / settlements can not promote or refund
 * it again.
 */
function promoteQueueHead(
  base: ResearchTickPatch,
  queue: readonly string[],
  research: readonly ResearchDef[],
): ResearchTickPatch {
  const remaining = [...queue];
  const dropped: string[] = [];
  let researchPoints = base.researchPoints;
  while (remaining.length > 0) {
    const head = remaining.shift() as string;
    const node = research.find((r) => r.id === head);
    const startable =
      node !== undefined &&
      !base.completedResearch.includes(head) &&
      node.prerequisites.every((p) => base.completedResearch.includes(p));
    if (node && startable) {
      return {
        ...base,
        activeResearch: head,
        researchProgress: 0,
        researchPoints,
        researchQueue: remaining,
        promotedId: head,
        droppedFromQueue: dropped,
      };
    }
    const refund = node ? requireFinite(`research "${head}" cost`, node.cost) : 0;
    if (refund < 0) fail(`research "${head}" cost must be >= 0, got ${refund}`);
    researchPoints = requireFinite("researchPoints", researchPoints + refund);
    dropped.push(head);
  }
  return {
    ...base,
    researchPoints,
    researchQueue: [],
    promotedId: null,
    droppedFromQueue: dropped,
  };
}

/**
 * Advance research by one tick. Returns `null` when there is nothing to
 * do (no active research and an empty queue, or the active id is unknown
 * to server config — the client also left an unknown id untouched).
 */
export function advanceResearchTick(
  state: ServerGameData,
  cache: Pick<MultiplierCache, "eventResearch" | "researchBonus">,
  research: readonly ResearchDef[],
): ResearchTickPatch | null {
  const activeId = state.activeResearch;
  const queue = readQueue(state);
  if (!activeId && queue.length === 0) return null;

  const completed = state.completedResearch;
  if (!Array.isArray(completed)) fail("completedResearch must be an array");
  const researchPoints = requireFinite("researchPoints", state.researchPoints);
  const researchCompletedStat = requireFinite(
    "stats.researchCompleted",
    state.stats?.researchCompleted,
  );

  const idle: ResearchTickPatch = {
    activeResearch: null,
    researchProgress: 0,
    completedResearch: completed,
    researchPoints,
    researchCompletedStat,
    completedId: null,
    researchQueue: queue,
    promotedId: null,
    droppedFromQueue: [],
  };

  // Idle with a queue: promote the head.
  if (!activeId) return promoteQueueHead(idle, queue, research);

  // Exactly-once guard: never complete or refund the same id twice.
  if (completed.includes(activeId)) {
    return promoteQueueHead(idle, queue, research);
  }

  const node = research.find((r) => r.id === activeId);
  if (!node) return null;

  const timeRequired = requireFinite(`research "${activeId}" timeRequired`, node.timeRequired);
  const progress = requireFinite("researchProgress", state.researchProgress);
  if (progress < 0) fail(`researchProgress must be >= 0, got ${progress}`);

  const next = requireFinite("researchProgress", progress + computeResearchSpeed(cache));

  if (next < timeRequired) {
    return { ...idle, activeResearch: activeId, researchProgress: next };
  }

  const refund = computeCompletionRefund(node.cost, getBalance().rp.completionRefundRatio);
  const done: ResearchTickPatch = {
    ...idle,
    completedResearch: [...completed, activeId],
    researchPoints: requireFinite("researchPoints", researchPoints + refund),
    researchCompletedStat: researchCompletedStat + 1,
    completedId: activeId,
  };
  return queue.length > 0 ? promoteQueueHead(done, queue, research) : done;
}
