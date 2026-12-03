/**
 * The app must use ONE AuthOrchestrator instance.
 *
 * AuthProvider attaches deps and runs startup() on it; the
 * AuthOrchestratorProvider context (read by useOrchestratorStatus →
 * GameShell's bootstrap gate) must expose the SAME instance. A second
 * `new AuthOrchestrator()` in the context provider was never started and
 * reported "idle" forever, so GameShell rendered chrome over the stub
 * store ($0 money).
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
const SINGLETON_MODULE = "src/lib/auth/orchestrator/singleton.ts";
// Dev-only harness page that drives an orchestrator with mocked deps; it
// intentionally owns an isolated instance and never touches the app one.
const ALLOWED_CONSTRUCTORS = new Set([
  SINGLETON_MODULE,
  "src/app/test/auth-orchestrator/page.tsx",
]);

function read(relativePath: string): string {
  return readFileSync(path.join(root, relativePath), "utf8");
}

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(path.join(root, dir))) {
    const rel = `${dir}/${entry}`;
    const stat = statSync(path.join(root, rel));
    if (stat.isDirectory()) {
      out.push(...listSourceFiles(rel));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(rel);
    }
  }
  return out;
}

describe("AuthOrchestrator singleton ownership", () => {
  it("AuthProvider and AuthOrchestratorProvider both use the shared singleton getter", () => {
    const authProvider = read("src/components/providers/AuthProvider.tsx");
    const authContext = read("src/lib/auth/orchestrator/AuthContext.tsx");

    expect(authProvider).toMatch(/getAuthOrchestratorSingleton\(\)/);
    expect(authProvider).not.toMatch(/function\s+getAuthOrchestratorSingleton/);
    expect(authContext).toMatch(
      /import\s+\{\s*getAuthOrchestratorSingleton\s*\}\s+from\s+["']\.\/singleton["']/,
    );
    expect(authContext).toMatch(/getAuthOrchestratorSingleton/);
    expect(read(SINGLETON_MODULE)).toMatch(
      /export\s+function\s+getAuthOrchestratorSingleton/,
    );
  });

  it("no app code constructs an AuthOrchestrator outside the singleton module", { timeout: 30_000 }, () => {
    const offenders = listSourceFiles("src")
      .filter((file) => !ALLOWED_CONSTRUCTORS.has(file))
      .filter((file) => /new\s+AuthOrchestrator\s*\(/.test(read(file)));
    expect(offenders).toEqual([]);
  });
});
