// GameShell must render the daily login popup from useDailyLoginCheck's
// result (the hook's result used to be discarded, so the popup never showed).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SHELL = readFileSync(join(process.cwd(), "src/components/game/GameShell.tsx"), "utf8");

describe("daily login popup wiring", () => {
  it("uses the hook result instead of discarding it", () => {
    expect(SHELL).toMatch(/const \{ dailyRewardDialogOpen, setDailyRewardDialogOpen \} =\s*useDailyLoginCheck\(\);/);
    expect(SHELL.match(/useDailyLoginCheck\(\)/g)).toHaveLength(1);
  });

  it("lazy-loads the dialog and renders it with the hook state", () => {
    expect(SHELL).toMatch(/const DailyRewardDialog = dynamic\(/);
    expect(SHELL).toMatch(
      /<DailyRewardDialog\s+open=\{dailyRewardDialogOpen\}\s+onOpenChange=\{setDailyRewardDialogOpen\}/,
    );
  });
});
