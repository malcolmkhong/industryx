/**
 * GameShell must fail closed before bootstrap completes.
 *
 * Regression: status "idle" mapped to `authScreen = null`, so the full
 * chrome rendered against the stub store (money 0). Now:
 *   - every non-ready status (incl. idle) maps to a non-null screen;
 *   - idle renders GameLoadingSkeleton inside the authScreen block;
 *   - status ready additionally requires the store to be hydrated
 *     (applyServerState sets hydrated=true) before the chrome mounts.
 *
 * Static-source inspection, matching gameplayBlockContract.test.ts —
 * GameShell pulls in too many providers/hooks for a cheap render test.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const SRC = readFileSync(
  join(process.cwd(), "src/components/game/GameShell.tsx"),
  "utf8",
);

const playableReturnIdx = SRC.search(/return\s*\(\s*<ErrorBoundary>/);
const authScreenBlockIdx = SRC.indexOf("if (authScreen) {");

describe("GameShell bootstrap gate fails closed", () => {
  it("maps every non-ready status (incl. idle) to a skeleton screen before the ready null", () => {
    const memoEnd = SRC.search(/return\s+null\s*;\s*\}\s*,\s*\[orchestrator\.status/);
    expect(memoEnd).toBeGreaterThan(-1);
    const nonReadyGuard = SRC.search(
      /if\s*\(\s*status\s*!==\s*["']ready["']\s*\)\s*\{\s*return\s*\{\s*kind:\s*["']skeleton["']/,
    );
    expect(nonReadyGuard).toBeGreaterThan(-1);
    expect(nonReadyGuard).toBeLessThan(memoEnd);
  });

  it("renders GameLoadingSkeleton for the skeleton screen inside the authScreen block", () => {
    const skeletonBranch = SRC.search(
      /if\s*\(\s*authScreen\.kind\s*===\s*["']skeleton["']\s*\)\s*\{\s*return\s*<GameLoadingSkeleton/,
    );
    expect(authScreenBlockIdx).toBeGreaterThan(-1);
    expect(skeletonBranch).toBeGreaterThan(authScreenBlockIdx);
    expect(skeletonBranch).toBeLessThan(playableReturnIdx);
  });

  it("requires a hydrated store (specific selector) before mounting the chrome", () => {
    expect(SRC).toMatch(/useGameStore\(\s*\(s\)\s*=>\s*s\.hydrated\s*\)/);
    const hydrationGate = SRC.search(
      /if\s*\(\s*!gameHydrated\s*\)\s*\{\s*return\s*<GameLoadingSkeleton/,
    );
    expect(hydrationGate).toBeGreaterThan(authScreenBlockIdx);
    expect(hydrationGate).toBeLessThan(playableReturnIdx);
  });

  it("does not subscribe to the whole store", () => {
    expect(SRC).not.toMatch(/useGameStore\(\s*\)/);
    expect(SRC).not.toMatch(/useGameStore\.getState\(/);
  });
});
