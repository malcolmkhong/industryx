/**
 * Bootstrap-retry DOM event bridge.
 *
 * The bootstrap error screen (rendered by GameShell) does not hold the
 * orchestrator instance, so it requests a retry by dispatching a window
 * CustomEvent. AuthProvider — which owns the orchestrator lifecycle —
 * listens for it and calls `orchestrator.retry()`.
 *
 * Double-fire safety: `retry()` only acts from `temporary_error` and
 * synchronously transitions to `resolving_session`, so repeated clicks
 * (or duplicate events) while a retry is in flight are no-ops.
 */

export const BOOTSTRAP_RETRY_EVENT = "industryx:bootstrap-retry";

interface RetryableOrchestrator {
  retry(): void;
}

/** Ask the owning AuthProvider to retry the bootstrap. */
export function requestBootstrapRetry(target: EventTarget = window): void {
  target.dispatchEvent(new CustomEvent(BOOTSTRAP_RETRY_EVENT));
}

/**
 * Subscribe `orchestrator.retry()` to the bootstrap-retry event.
 * Returns an idempotent unsubscribe function.
 */
export function listenForBootstrapRetry(
  orchestrator: RetryableOrchestrator,
  target: EventTarget = window,
): () => void {
  const onRetry = () => {
    try {
      orchestrator.retry();
    } catch (err) {
      console.warn("[bootstrapRetryEvent] retry threw:", err);
    }
  };
  target.addEventListener(BOOTSTRAP_RETRY_EVENT, onRetry);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    target.removeEventListener(BOOTSTRAP_RETRY_EVENT, onRetry);
  };
}

// ─── Account-progress conflict resolution ──────────────────────────

export const BOOTSTRAP_RESOLVE_CONFLICT_EVENT = "industryx:bootstrap-resolve-conflict";

export type ConflictChoice = "keep_auth" | "keep_guest";

interface ConflictResolvableOrchestrator {
  resolveConflict(choice: ConflictChoice): void;
}

function isConflictChoice(value: unknown): value is ConflictChoice {
  return value === "keep_auth" || value === "keep_guest";
}

/**
 * Ask the owning AuthProvider to resolve an ACCOUNT_PROGRESS_CONFLICT with
 * the player's explicit choice. Double-fire safe for the same reason as
 * retry: the orchestrator acts only from `conflict` and leaves it
 * synchronously.
 */
export function requestConflictResolution(
  choice: ConflictChoice,
  target: EventTarget = window,
): void {
  target.dispatchEvent(
    new CustomEvent(BOOTSTRAP_RESOLVE_CONFLICT_EVENT, { detail: { choice } }),
  );
}

/** Subscribe `orchestrator.resolveConflict(choice)`; returns unsubscribe. */
export function listenForConflictResolution(
  orchestrator: ConflictResolvableOrchestrator,
  target: EventTarget = window,
): () => void {
  const onResolve = (event: Event) => {
    const choice = (event as CustomEvent<{ choice?: unknown }>).detail?.choice;
    // Unknown payloads are ignored: a choice is never inferred.
    if (!isConflictChoice(choice)) return;
    try {
      orchestrator.resolveConflict(choice);
    } catch (err) {
      console.warn("[bootstrapRetryEvent] resolveConflict threw:", err);
    }
  };
  target.addEventListener(BOOTSTRAP_RESOLVE_CONFLICT_EVENT, onResolve);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    target.removeEventListener(BOOTSTRAP_RESOLVE_CONFLICT_EVENT, onResolve);
  };
}
