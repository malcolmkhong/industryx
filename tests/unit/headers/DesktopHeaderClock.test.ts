/**
 * tests/unit/headers/DesktopHeaderClock.test.ts — world-clock wiring for
 * DesktopHeader (SERVER_TIME_AUDIT D4).
 *
 * Why static: this repo's component test pattern (see
 * tests/unit/components/auth/bootstrapScreens.test.ts) is to read the source
 * and assert invariants. The clock math itself is unit-tested in
 * tests/unit/headers/headerClockMath.test.ts and the hook in
 * tests/unit/headers/useHeaderClock.test.tsx.
 *
 * Invariants we depend on:
 *   1. The world clock (HH:MM) is SHARED: `formatWorldClock(worldUtcMs,
 *      worldClock)` where `worldUtcMs` is server UTC from `useHeaderClock`
 *      — never derived from the per-player `gameTick` or `Date.now()`.
 *   2. "tick N" is the player's own tick interpolated by `useHeaderClock`
 *      (reset on each server gameTick, advances at game speed) — the old
 *      `gameTick + perSecondTick` counter (never reset, ignored speed) is gone.
 *   3. `formatClock(new Date())` / `formatShortDate` are not used.
 *   4. The aria-label says "World time … UTC".
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_PATH = join(
  process.cwd(),
  "src/components/game/headers/DesktopHeader.tsx",
);
const SRC = readFileSync(SRC_PATH, "utf8");

describe("DesktopHeader — clock display wiring", () => {
  it("imports formatWorldClock from @/lib/utils/time", () => {
    expect(SRC).toMatch(/import\s*\{[^}]*formatWorldClock[^}]*\}\s*from\s*["']@\/lib\/utils\/time["']/);
  });

  it("calls formatWorldClock with the server-anchored worldUtcMs + worldClock", () => {
    expect(SRC).toMatch(/formatWorldClock\s*\(\s*worldUtcMs\s*,\s*worldClock\s*\)/);
  });

  it("never feeds the per-player tick into the world clock", () => {
    expect(SRC).not.toMatch(/formatWorldClock\s*\(\s*(displayTick|gameTick)/);
  });

  it("uses the DEFAULT_WORLD_CLOCK descriptor (display offset)", () => {
    expect(SRC).toMatch(/DEFAULT_WORLD_CLOCK/);
  });

  it("derives displayTick and worldUtcMs from useHeaderClock()", () => {
    expect(SRC).toMatch(
      /import\s*\{\s*useHeaderClock\s*\}\s*from\s*["']@\/lib\/hooks\/page\/worldClock\/useHeaderClock["']/,
    );
    expect(SRC).toMatch(
      /const\s*\{\s*displayTick\s*,\s*worldUtcMs\s*\}\s*=\s*useHeaderClock\s*\(\s*\)/,
    );
  });

  it("no longer uses the never-reset gameTick + perSecondTick counter", () => {
    expect(SRC).not.toMatch(/perSecondTick/);
    expect(SRC).not.toMatch(/usePerSecondTick/);
  });

  it("uses 'World time … UTC' in the clock aria-label", () => {
    expect(SRC).toMatch(/aria-label=\{`World time \$\{worldTime\} UTC/);
  });
});

describe("DesktopHeader — legacy clock removal", () => {
  it("no longer calls formatClock(new Date())", () => {
    expect(SRC).not.toMatch(/formatClock\s*\(\s*new Date\(\)\s*\)/);
  });

  it("no longer imports formatShortDate", () => {
    expect(SRC).not.toMatch(/formatShortDate/);
  });

  it("no longer renders the date span", () => {
    expect(SRC).not.toMatch(/formatShortDate\s*\(\s*new Date\(\)\s*\)/);
  });
});
