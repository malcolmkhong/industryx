/**
 * File-size budget (AGENTS.md "File Size & Decomposition").
 *
 * - Files over 2000 LOC must not receive new feature logic until a
 *   decomposition plan exists. This test enforces a ratchet: no NEW file
 *   may cross 2000 lines, and the known legacy offenders may not grow
 *   past their recorded size. Lower a cap (or delete the entry) whenever
 *   a file is decomposed.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const SRC = path.join(ROOT, "src");
const HARD_LIMIT = 2000;

/** Legacy files above HARD_LIMIT → max allowed line count (ratchet). */
const LEGACY_CAPS: Record<string, number> = {
  // Decomposition tracked: split by modal / route editor / fleet views.
  "src/components/game/TransportPanel.tsx": 3536,
  // Generated Supabase database types — not hand-maintained.
  "src/lib/db/types.ts": 2358,
};

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function lineCount(file: string): number {
  return readFileSync(file, "utf8").split("\n").length;
}

describe("file-size budget", () => {
  const files = walk(SRC).map((full) => ({
    rel: path.relative(ROOT, full).split(path.sep).join("/"),
    lines: lineCount(full),
  }));

  it("no new source file exceeds the 2000-line hard limit", () => {
    const offenders = files
      .filter((f) => f.lines > HARD_LIMIT && !(f.rel in LEGACY_CAPS))
      .map((f) => `${f.rel} (${f.lines})`);
    expect(offenders, "Decompose before adding logic").toEqual([]);
  });

  it("legacy oversized files do not grow past their recorded cap", () => {
    const grown = files
      .filter((f) => f.rel in LEGACY_CAPS && f.lines > LEGACY_CAPS[f.rel])
      .map((f) => `${f.rel}: ${f.lines} > cap ${LEGACY_CAPS[f.rel]}`);
    expect(grown).toEqual([]);
  });

  it("every legacy cap still points at an existing oversized file", () => {
    const byRel = new Map(files.map((f) => [f.rel, f.lines]));
    const stale = Object.keys(LEGACY_CAPS).filter(
      (rel) => (byRel.get(rel) ?? 0) <= HARD_LIMIT,
    );
    expect(stale, "Remove caps for decomposed/deleted files").toEqual([]);
  });
});
