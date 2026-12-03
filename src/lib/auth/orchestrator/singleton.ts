/**
 * Process-wide AuthOrchestrator singleton.
 *
 * Both the bootstrap owner (`AuthProvider`, which attaches deps and runs
 * `startup()`) and the React status context (`AuthOrchestratorProvider`,
 * read by `useOrchestratorStatus` / GameShell) MUST observe the same
 * instance. Previously the context created its own never-started
 * orchestrator, so consumers saw "idle" forever while the real bootstrap
 * ran on a different instance.
 *
 * Lazy-instantiated so SSR module evaluation does not construct it, and
 * survives React strict-mode remounts (module scope, not component state).
 * Do not call `new AuthOrchestrator()` anywhere else in app code.
 */

import { AuthOrchestrator } from "./AuthOrchestrator";

let orchestratorSingleton: AuthOrchestrator | null = null;

export function getAuthOrchestratorSingleton(): AuthOrchestrator {
  if (!orchestratorSingleton) {
    orchestratorSingleton = new AuthOrchestrator();
  }
  return orchestratorSingleton;
}
