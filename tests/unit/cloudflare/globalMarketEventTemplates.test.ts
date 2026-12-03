// Global market event templates (game_config_event_templates, scope
// global_market). Before 2026-12-03 the live rows economicBoom and
// marketCrash had effects without `target`, and the parser rejected the
// WHOLE set → no global market event could ever start. The rows now use
// target "all" (backup: docs/db-backups/event-templates-backup-20261203.json)
// and the parser skips + logs an individual invalid template.

import { describe, expect, it, vi } from "vitest";
import {
  GLOBAL_MARKET_ALL_TARGET,
  advanceGlobalMarketEvent,
  parseGlobalMarketEventTemplates,
  resolveGlobalMarketEventTick,
} from "../../../cloudflare/markettick/shared/globalMarketEventScheduler.js";

const base = {
  scope: "global_market",
  is_active: true,
  selection_weight: 1,
  duration_unit: "seconds",
  duration_min: 1800,
  duration_max: 5400,
};

/** Active global_market rows as stored live after the 2026-12-03 fix. */
const LIVE_FIXED = [
  { ...base, id: "aiRevolution", name: "AI Revolution", description: "AI breakthrough! Research speed doubled, AI chip demand surges.", icon: "game-icons:brain", effects: [{ type: "marketPriceMultiplier", value: 2, target: "aiChip" }] },
  { ...base, id: "economicBoom", name: "Economic Boom", description: "The economy is booming! All sell prices increased by 50%.", icon: "game-icons:profit", effects: [{ type: "marketPriceMultiplier", value: 1.5, target: "all" }] },
  { ...base, id: "greenInitiative", name: "Green Initiative", description: "Environmental regulations boost clean energy production!", icon: "game-icons:sprout", effects: [{ type: "marketPriceMultiplier", value: 0.6, target: "coal" }] },
  { ...base, id: "marketCrash", name: "Market Crash", description: "Financial crisis! All prices drop 40%.", icon: "game-icons:falling", effects: [{ type: "marketPriceMultiplier", value: 0.6, target: "all" }] },
  { ...base, id: "oilCrisis", name: "Oil Crisis", description: "Global oil supplies disrupted! Oil prices soar while production slows.", icon: "game-icons:oil-rig", effects: [{ type: "marketPriceMultiplier", value: 2.5, target: "oil" }] },
  { ...base, id: "spaceRace", name: "Space Race", description: "Space program demands advanced materials! Quantum and nano prices skyrocket.", icon: "game-icons:rocket-thruster", effects: [{ type: "marketPriceMultiplier", value: 3, target: "quantumPart" }, { type: "marketPriceMultiplier", value: 3, target: "nanoMaterial" }, { type: "marketPriceMultiplier", value: 2, target: "advancedAlloy" }] },
  { ...base, id: "tradeWar", name: "Trade War", description: "International tensions rise! Rare earth prices double.", icon: "game-icons:sword-clash", effects: [{ type: "marketPriceMultiplier", value: 2, target: "rareEarth" }, { type: "marketPriceMultiplier", value: 1.8, target: "lithium" }] },
];

/** The two rows as they were before the fix (no `target`). */
const LEGACY_TARGETLESS = LIVE_FIXED.map((row) =>
  row.id === "economicBoom" || row.id === "marketCrash"
    ? { ...row, effects: row.effects.map(({ type, value }) => ({ type, value })) }
    : row,
);

const SCHEDULE_ROW = {
  id: "global",
  check_interval_seconds: 1800,
  trigger_chance: 0.2,
  max_active_events: 1,
  cooldown_seconds: 1800,
};

const silent = { warn: vi.fn() };

describe("parseGlobalMarketEventTemplates", () => {
  it("accepts every live template after the fix (7/7, no warnings)", () => {
    const logger = { warn: vi.fn() };
    const parsed = parseGlobalMarketEventTemplates(LIVE_FIXED, logger);
    expect(parsed?.map((t: { id: string }) => t.id)).toEqual(LIVE_FIXED.map((t) => t.id));
    expect(logger.warn).not.toHaveBeenCalled();
    expect(GLOBAL_MARKET_ALL_TARGET).toBe("all");
  });

  it("skips and logs an individually invalid template instead of rejecting the set", () => {
    const logger = { warn: vi.fn() };
    const parsed = parseGlobalMarketEventTemplates(LEGACY_TARGETLESS, logger);
    expect(parsed?.map((t: { id: string }) => t.id)).toEqual([
      "aiRevolution",
      "greenInitiative",
      "oilCrisis",
      "spaceRace",
      "tradeWar",
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(logger.warn).toHaveBeenCalledWith(
      "[GlobalMarketEvents] skipping invalid template",
      { id: "economicBoom", problems: ["effects[0]"] },
    );
  });

  it("ignores inactive / other-scope rows silently and returns null only for a non-array read", () => {
    const logger = { warn: vi.fn() };
    expect(
      parseGlobalMarketEventTemplates(
        [
          { ...LIVE_FIXED[0], is_active: false, effects: [{}] },
          { ...LIVE_FIXED[0], scope: "factory", effects: [{}] },
        ],
        logger,
      ),
    ).toEqual([]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(parseGlobalMarketEventTemplates(null, logger)).toBeNull();
  });

  it("reports structural problems by field", () => {
    const logger = { warn: vi.fn() };
    parseGlobalMarketEventTemplates(
      [{ ...LIVE_FIXED[4], duration_min: 600, duration_max: 300, selection_weight: 0 }],
      logger,
    );
    expect(logger.warn).toHaveBeenCalledWith("[GlobalMarketEvents] skipping invalid template", {
      id: "oilCrisis",
      problems: ["selection_weight", "duration_range"],
    });
  });
});

describe("global market event lifecycle with the fixed live templates", () => {
  it("a due check starts an event (scheduler no longer degraded)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const nowMs = Date.parse("2026-12-03T00:00:00.000Z");
    const result = resolveGlobalMarketEventTick({
      state: { active_global_event: null, global_event_cooldown_until: null, global_event_next_check_at: null },
      scheduleRow: SCHEDULE_ROW,
      templateRows: LIVE_FIXED,
      nowMs,
      random: () => 0,
    });
    expect(result.degraded).toBe(false);
    expect(result.activeEvent).toMatchObject({ templateId: "aiRevolution", startedAt: "2026-12-03T00:00:00.000Z" });
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("can select an all-target template and persists its target", () => {
    const templates = parseGlobalMarketEventTemplates(LIVE_FIXED, silent);
    const nowMs = Date.parse("2026-12-03T00:00:00.000Z");
    // roll 0 passes the 20% chance; the 2nd roll 0.2 lands on economicBoom (index 1 of 7).
    const rolls = [0, 0.2, 0];
    const result = advanceGlobalMarketEvent({
      activeEvent: null,
      cooldownUntil: null,
      nextCheckAt: null,
      templates,
      schedule: { checkIntervalSeconds: 1800, triggerChance: 0.2, cooldownSeconds: 1800 },
      nowMs,
      random: () => rolls.shift() ?? 0,
    });
    expect(result.activeEvent).toMatchObject({
      templateId: "economicBoom",
      effects: [{ id: "economicBoom-effect-0", type: "marketPriceMultiplier", target: "all", value: 1.5 }],
    });
  });

  it("before the fix the whole set was usable minus the two bad rows (no longer degraded)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const result = resolveGlobalMarketEventTick({
      state: { active_global_event: null },
      scheduleRow: SCHEDULE_ROW,
      templateRows: LEGACY_TARGETLESS,
      nowMs: Date.parse("2026-12-03T00:00:00.000Z"),
      random: () => 0,
    });
    expect(result.degraded).toBe(false);
    expect(result.activeEvent).toMatchObject({ templateId: "aiRevolution" });
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
