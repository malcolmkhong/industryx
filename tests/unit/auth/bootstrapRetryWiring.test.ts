/**
 * Source-pattern guard: the bootstrap error screen's Retry button must be
 * wired end-to-end. GameShell dispatches the retry event; AuthProvider
 * (the orchestrator owner) subscribes inside its orchestrator effect and
 * unsubscribes in that effect's cleanup. Rendering AuthProvider needs a
 * full Supabase/router harness, so the wiring is asserted on source; the
 * event → retry() behavior is covered in
 * tests/unit/orchestrator/AuthOrchestrator.restartAndRetry.test.ts.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("bootstrap retry wiring", () => {
  it("AuthProvider subscribes to the retry event and unsubscribes on cleanup", () => {
    const src = read("src/components/providers/AuthProvider.tsx");
    expect(src).toMatch(
      /const unsubBootstrapRetry = listenForBootstrapRetry\(orchestrator\)/,
    );
    expect(src).toMatch(/unsubBootstrapRetry\(\);/);
    expect(src).not.toMatch(/registerBootstrapRetryHandler/);
  });

  it("GameShell's retry handler dispatches the shared retry event", () => {
    const src = read("src/components/game/GameShell.tsx");
    expect(src).toMatch(/requestBootstrapRetry\(\)/);
    expect(src).not.toMatch(/orchestrator\/registry"\)\.then/);
  });
});
