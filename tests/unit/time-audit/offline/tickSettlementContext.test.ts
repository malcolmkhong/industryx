// Item 9: the offline-progress route and the action / live-tick path load
// the engine config + tick tunables through ONE loader, so the same
// interval settles identically (transport, prestige bonuses, mega
// projects included) whichever request runs first.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchGameConfigFromSupabase: vi.fn(),
  ensureConfigLoaded: vi.fn(),
}));

vi.mock("@/lib/db/config/serverConfigFetcher", () => ({
  fetchGameConfigFromSupabase: mocks.fetchGameConfigFromSupabase,
}));
vi.mock("@/lib/game/config/server/configLoader.server", () => ({
  ensureConfigLoaded: mocks.ensureConfigLoaded,
}));

import { loadTickSettlementContext } from "@/lib/game/actions/server/shared/tickSettlementContext";

const FULL_CONFIG = {
  buildings: { ironMine: { type: "ironMine" } },
  workers: [],
  research: [],
  transport: [{ id: "truck" }],
  prestigeBonuses: [{ id: "pb1" }],
  megaProjects: [{ id: "dyson" }],
  gameConfig: { id: "global", tick_interval_ms: 1000, max_offline_ticks: 28_800, min_offline_ms: 60_000 },
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.ensureConfigLoaded.mockResolvedValue({ ok: true });
  mocks.fetchGameConfigFromSupabase.mockResolvedValue({ config: FULL_CONFIG, partialErrors: [], idMigrationMap: {} });
});

describe("loadTickSettlementContext", () => {
  it("returns the full engine config (incl. transport / prestige / mega) and tunables", async () => {
    const ctx = await loadTickSettlementContext();
    expect(ctx.config).toBe(FULL_CONFIG);
    expect(ctx.config.transport).toHaveLength(1);
    expect(ctx.config.prestigeBonuses).toHaveLength(1);
    expect(ctx.config.megaProjects).toHaveLength(1);
    expect(ctx.settlementConfig).toEqual({
      tickIntervalMs: 1000,
      maxCatchUpTicks: 28_800,
      minOfflineMs: 60_000,
      // tests/setup.ts DEFAULT_TEST_BALANCE limits.maxTickRatePerSecond
      maxTickRatePerSecond: expect.any(Number),
    });
  });

  it("fails closed when the balance is not loaded", async () => {
    mocks.ensureConfigLoaded.mockResolvedValueOnce({ ok: false, error: "db down" });
    await expect(loadTickSettlementContext()).rejects.toThrow(/Balance config unavailable/);
    expect(mocks.fetchGameConfigFromSupabase).not.toHaveBeenCalled();
  });

  it("fails closed when the game config is unavailable", async () => {
    mocks.fetchGameConfigFromSupabase.mockResolvedValueOnce({ config: null, partialErrors: ["buildings"], idMigrationMap: {} });
    await expect(loadTickSettlementContext()).rejects.toThrow(/Config unavailable/);
  });

  it("fails closed when the tick tunables are missing or out of range", async () => {
    mocks.fetchGameConfigFromSupabase.mockResolvedValueOnce({
      config: { ...FULL_CONFIG, gameConfig: {} },
      partialErrors: [],
      idMigrationMap: {},
    });
    await expect(loadTickSettlementContext()).rejects.toThrow(RangeError);
    mocks.fetchGameConfigFromSupabase.mockResolvedValueOnce({
      config: { ...FULL_CONFIG, gameConfig: { ...FULL_CONFIG.gameConfig, max_offline_ticks: 0 } },
      partialErrors: [],
      idMigrationMap: {},
    });
    await expect(loadTickSettlementContext()).rejects.toThrow(/max_offline_ticks/);
  });
});

describe("both settlement paths share the loader (source contract)", () => {
  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

  it("applyElapsedTicks and the offline route call loadTickSettlementContext", () => {
    const action = read("src/lib/auth/applyElapsedTicks.ts");
    const offline = read("src/app/api/game/state/offline-progress/route.ts");
    for (const src of [action, offline]) {
      expect(src).toContain("loadTickSettlementContext(");
      expect(src).not.toContain("tickSettlementConfigFromGameConfigRow(");
      expect(src).not.toContain("validateTickSettlementConfig(");
    }
    // No private reduced config builder left in the offline route.
    expect(offline).not.toContain("loadFullConfig");
    expect(offline).not.toContain("DEFAULT_BALANCE_SUBSET");
  });
});
