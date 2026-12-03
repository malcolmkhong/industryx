// ============================================================================
// IndustriaX: Cron — Validate Ticks (Phase 7.2)
// Periodic anti-cheat: validates active players' money against theoretical max.
// Catches "gradual money inflation" cheaters who stay under per-save delta
// thresholds but accumulate illegitimate money over time.
//
// Schedule: Every 30 minutes via Supabase pg_cron (see migration 060+).
// Phase 5.4: spot-check is cheap (no full_state fetch). Most cheats are
// caught by per-action validation in /api/game/actions/legacy + /api/game/state/sync;
// this cron is a backup that scans only suspicious players deeply.
// ============================================================================

import { NextResponse } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getDbClient } from '@/lib/db/access';
import { computeMaxPossibleMoney } from "@/lib/game/server-time/serverTickValidator";
import { DEFAULT_BALANCE_SUBSET, type GameConfig } from "@/lib/game/config/config";
import type { ServerGameData } from "@/lib/game/shared/types/types";
import { checkRateLimit, RATE_LIMITS } from "@/lib/auth/rateLimiter";
import { requireCronSecret } from "@/lib/auth/cronAuth.server";
import { getServerNowISO } from "@/lib/auth/serverTime";
import { logActionAsync } from "@/lib/auth/gameStateValidator";
import {
  loadActivePlayersSince,
  loadFullStateForUser,
  type ServerGameStateForCron,
} from "@/lib/db/game/serverGameState";
import {
  loadTickValidationBaselines,
  recordTickValidationBaselines,
  releaseCronLease,
  tryAcquireCronLease,
  type TickValidationBaseline,
  type TickValidationBaselineUpdate,
} from "@/lib/db/game/tickValidation";
import { ensureConfigLoaded } from "@/lib/game/config/server/configLoader.server";
import {
  BUILDING_DEFS,
  WORKER_DEFS,
  WEATHER_DEFS,
  RESEARCH_TREE,
  RESOURCE_META,
  INITIAL_MARKET,
  TRANSPORT_DEFS,
  AUTOMATION_UNLOCKS,
  PRESTIGE_BONUSES,
  RANK_THRESHOLDS,
  QUEST_DEFS,
  WEEKLY_DAILY_REWARDS,
  EVENT_TEMPLATES,
  SEASONAL_EVENTS,
  INITIAL_MEGA_PROJECTS,
  TRADABLE_RESOURCE_IDS,
  PRODUCTION_CHAINS,
} from "@/lib/game/config/configCache";

// Mark as dynamic to prevent Next.js from caching cron responses
export const dynamic = "force-dynamic";

// ─── Types ────────────────────────────────────────────────────────────────

// ─── Config Builder ───────────────────────────────────────────────────────

/**
 * Construct a GameConfig from the configCache live bindings.
 * The configCache is populated from Supabase at startup via
 * configLoader.server.ts → ensureConfigLoaded(), which is invoked
 * by this route's POST handler (step 2.5 below) before this
 * function ever runs. If Supabase is unreachable, the cron run
 * is aborted and this function is never called (fail-closed).
 *
 * We use the same configCache that the client uses so the server's
 * production calculation matches what the client should produce.
 */
function buildConfigFromCache(): GameConfig {
  return {
    buildings: BUILDING_DEFS,
    resources: Object.fromEntries(
      Object.entries(RESOURCE_META).map(([key, val]) => [
        key,
        {
          name: val.name,
          icon: val.icon,
          tier: val.tier,
          color: val.color,
          category: "raw",
          baseCapacity: val.baseCapacity,
        },
      ]),
    ),
    research: RESEARCH_TREE.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      category: r.category,
      tier: r.tier,
      cost: r.cost,
      timeRequired: r.timeRequired,
      prerequisites: r.prerequisites,
      effects: r.effects as unknown as Record<string, unknown>[],
      icon: r.icon,
    })),
    market: INITIAL_MARKET.map((m) => ({
      resource: m.resource,
      basePrice: m.basePrice,
      demand: m.demand,
      supply: m.supply,
      volatility: m.volatility,
      isTradable: true,
    })),
    tradableResourceIds: [...TRADABLE_RESOURCE_IDS] as string[],
    weather: Object.fromEntries(
      Object.entries(WEATHER_DEFS).map(([key, w]) => [
        key,
        {
          name: w.name,
          icon: w.icon,
          productionMultiplier: w.productionMultiplier,
          solarMultiplier: w.solarMultiplier,
          windMultiplier: w.windMultiplier,
          description: w.description,
        },
      ]),
    ),
    workers: Object.values(WORKER_DEFS).map((w) => ({
      id: w.type,
      name: w.name,
      description: w.description,
      baseHireCost: w.baseHireCost,
      effects: w.effects,
      icon: w.icon,
    })),
    transport: Object.values(TRANSPORT_DEFS).map((t) => ({
      id: t.type,
      name: t.name,
      description: t.description,
      baseCost: t.baseCost,
      baseThroughput: t.baseThroughput,
      upgradeMultiplier: t.upgradeMultiplier,
      icon: t.icon,
    })),
    automation: AUTOMATION_UNLOCKS.map((a) => ({
      id: a.type,
      name: a.name,
      description: a.description,
      cost: a.cost,
      requiresResearch: a.requiresResearch ?? null,
      icon: a.icon,
    })),
    prestigeBonuses: PRESTIGE_BONUSES.map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      cost: p.cost,
      effect: p.effect,
    })),
    rankThresholds: RANK_THRESHOLDS.map((r) => ({
      rank: 0,
      name: r.name,
      scoreRequired: r.minScore,
    })),
    quests: QUEST_DEFS.map((q) => ({
      id: q.id,
      name: q.name,
      description: q.description,
      type: q.type,
      category: q.category,
      gameTier: q.gameTier ?? 0,
      steps: q.steps as unknown as Record<string, unknown>[],
      reward: q.reward as Record<string, unknown>,
      targetResource: q.targetResource ?? null,
      targetBuilding: q.targetBuilding ?? null,
      icon: q.icon,
    })),
    dailyRewards: WEEKLY_DAILY_REWARDS.map((d) => ({
      day: d.day,
      type: d.type,
      amount: d.amount,
      resourceId: "resource" in d ? (d as { resource: string }).resource : null,
    })),
    eventTemplates: EVENT_TEMPLATES.map((e) => ({
      id: (e as { type?: string }).type ?? "",
      name: e.name,
      description: e.description,
      type: (e as { type?: string }).type ?? "",
      duration: e.duration,
      effects: e.effects as Record<string, unknown>[],
      icon: e.icon,
    })),
    seasonalEvents: SEASONAL_EVENTS.map((s) => ({
      id: (s as { id?: string }).id ?? "",
      name: s.name,
      description: s.description,
      season: "",
      startDate: "",
      endDate: "",
      effects: s.effects as unknown as Record<string, unknown>[],
      rewards: [],
      icon: s.icon,
      isActive: true,
    })),
    megaProjects: INITIAL_MEGA_PROJECTS.map((m) => ({
      id: m.type,
      name: m.name,
      description: m.description,
      icon: m.icon,
      stages: m.stages as unknown as Record<string, unknown>[],
      bonus: m.bonus as Record<string, unknown>,
      unlockRequirement: m.unlockRequirement as Record<string, unknown>,
    })),
    gameConfig: {},
    balance: DEFAULT_BALANCE_SUBSET,
    productionChains: PRODUCTION_CHAINS.map((c) => ({
      id: (c as { id?: string }).id ?? "",
      upstreamBuilding: (c as { upstream?: string }).upstream ?? "",
      downstreamBuilding: (c as { downstream?: string }).downstream ?? "",
      resourceId: (c as { resource?: string }).resource ?? "",
    })),
    loadedAt: Date.now(),
    source: "supabase",
  };
}

// ─── Handlers ─────────────────────────────────────────────────────────────

/** pg_cron runs every 30 min; a run never legitimately exceeds this. */
const LEASE_JOB_NAME = "validate-ticks";
const LEASE_TTL_SECONDS = 15 * 60;
/** Players with a server tick inside this window are scanned. */
const ACTIVE_WINDOW_MS = 5 * 60 * 1000;
/** Minimum baseline window before the money bound is evaluated. */
const MIN_ELAPSED_TICKS = 10;
/** SEC-010 allowed game speeds. */
const ALLOWED_GAME_SPEEDS = new Set([1, 2, 5, 10]);

interface PlayerCheckResult {
  flagged: boolean;
  baseline: TickValidationBaselineUpdate | null;
}

/**
 * POST — Run the tick validation cron job.
 *
 * Auth: `Authorization: Bearer <CRON_SECRET>` via requireCronSecret
 * (constant-time; 503 when unset, 401 when missing/wrong).
 * Clock: Postgres now_iso() only (never the Node clock).
 * Overlap: a run-level DB lease; a concurrent run is skipped, and when the
 * lease RPC is unavailable (migration not applied) the run is skipped.
 * Money bound: anchored on the server-owned baseline recorded by the
 * previous run (tick_validation_baselines), never on the money under test.
 */
export async function POST(request: Request): Promise<NextResponse> {
  // ── 1. Auth check ─────────────────────────────────────────────────────
  const authError = requireCronSecret(request);
  if (authError) return authError;

  // ── 2. Rate limiting ──────────────────────────────────────────────────
  const rateLimitResult = await checkRateLimit(
    "cron",
    RATE_LIMITS.sync,
    "validate-ticks",
  );
  if (rateLimitResult) return rateLimitResult;

  // ── 2.5 Config loader (fail-closed) ───────────────────────────────────
  // Bind Supabase config into configCache BEFORE running anti-cheat.
  // If Supabase is unreachable, ABORT the cron run — running anti-cheat
  // against an empty cache would silently weaken detection.
  const configLoad = await ensureConfigLoaded();
  if (!configLoad.ok) {
    console.error(
      "[Cron] validate-ticks: ABORTED — config not loaded from Supabase. " +
        "Reason: " +
        (configLoad.error ?? "unknown") +
        ". " +
        "This run is intentionally skipped to preserve anti-cheat integrity.",
    );
    return NextResponse.json(
      {
        error: "Config unavailable — anti-cheat skipped to preserve integrity",
        reason: configLoad.error,
        partialErrors: configLoad.partialErrors,
        players_checked: 0,
        flagged_count: 0,
      },
      { status: 503 },
    );
  }

  // ── 3. Database client ────────────────────────────────────────────────
  const supabase = getDbClient();
  if (!supabase) {
    return NextResponse.json(
      { error: "Database not configured" },
      { status: 503 },
    );
  }

  // ── 3.5 Authoritative DB clock ────────────────────────────────────────
  let nowMs: number;
  try {
    nowMs = Date.parse(await getServerNowISO(supabase));
  } catch (err) {
    console.error("[Cron] validate-ticks: server time unavailable:", err);
    return NextResponse.json(
      { error: "Server time unavailable", players_checked: 0, flagged_count: 0 },
      { status: 503 },
    );
  }
  if (!Number.isFinite(nowMs)) {
    return NextResponse.json(
      { error: "Server time unavailable", players_checked: 0, flagged_count: 0 },
      { status: 503 },
    );
  }

  // ── 3.6 Run-level lease (prevents overlapping runs double-flagging) ───
  const holder = crypto.randomUUID();
  const lease = await tryAcquireCronLease(supabase, LEASE_JOB_NAME, holder, LEASE_TTL_SECONDS);
  if (lease === "held") {
    console.warn("[Cron] validate-ticks: another run holds the lease; skipping.");
    return NextResponse.json({
      skipped: true,
      reason: "run_in_progress",
      players_checked: 0,
      flagged_count: 0,
    });
  }
  if (lease === "unavailable") {
    console.warn(
      "[Cron] validate-ticks: run lease RPC unavailable (migration not applied?); " +
        "skipping run to avoid duplicate flags.",
    );
    return NextResponse.json(
      { skipped: true, reason: "lease_unavailable", players_checked: 0, flagged_count: 0 },
      { status: 503 },
    );
  }

  try {
    return await runValidation(supabase, nowMs);
  } catch (err) {
    console.error("[Cron] validate-ticks: unexpected error:", err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Internal error" },
      { status: 500 },
    );
  } finally {
    await releaseCronLease(supabase, LEASE_JOB_NAME, holder);
  }
}

async function runValidation(
  supabase: SupabaseClient,
  nowMs: number,
): Promise<NextResponse> {
  // ── 4. Query active players (last_tick_at within 5 minutes, DB clock) ──
  const cutoffIso = new Date(nowMs - ACTIVE_WINDOW_MS).toISOString();

  let activePlayers: ServerGameStateForCron[];
  try {
    activePlayers = await loadActivePlayersSince(cutoffIso);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[Cron] validate-ticks: query error:", message);
    return NextResponse.json(
      { error: "Failed to query active players" },
      { status: 500 },
    );
  }

  if (activePlayers.length === 0) {
    return NextResponse.json({ players_checked: 0, flagged_count: 0 });
  }

  // ── 5. Build game config + load server-owned baselines ────────────────
  const config: GameConfig = buildConfigFromCache();
  const baselines = await loadTickValidationBaselines(
    supabase,
    activePlayers.map((p) => p.user_id),
  );
  if (baselines === null) {
    console.warn(
      "[Cron] validate-ticks: baselines unavailable (migration not applied?); " +
        "money bound check skipped this run.",
    );
  }

  // ── 6. Spot-check (scalar columns), deep check only for suspicious ────
  const results = await Promise.all(
    activePlayers.map((player) =>
      checkPlayer(supabase, player, baselines, config, nowMs),
    ),
  );

  const flaggedCount = results.filter((r) => r.flagged).length;
  if (baselines !== null) {
    const updates = results
      .map((r) => r.baseline)
      .filter((b): b is TickValidationBaselineUpdate => b !== null);
    await recordTickValidationBaselines(supabase, updates);
  }

  return NextResponse.json({
    players_checked: activePlayers.length,
    flagged_count: flaggedCount,
  });
}

async function checkPlayer(
  supabase: SupabaseClient,
  player: ServerGameStateForCron,
  baselines: Map<string, TickValidationBaseline> | null,
  config: GameConfig,
  nowMs: number,
): Promise<PlayerCheckResult> {
  const money = player.money;
  // Negative / non-finite money is always a bug or a cheat.
  if (typeof money !== "number" || !Number.isFinite(money) || money < 0) {
    const flagged = await flagSuspicious(
      supabase,
      player.user_id,
      typeof money === "number" ? money : Number.NaN,
      player.game_tick,
      "negative_money",
    );
    return { flagged, baseline: null };
  }

  // SEC-010: skip rows with an invalid game speed (never assume 1).
  if (!ALLOWED_GAME_SPEEDS.has(player.game_speed)) {
    console.warn(
      `[Cron] validate-ticks: skipping ${player.user_id}: invalid game_speed ${String(player.game_speed)}`,
    );
    return { flagged: false, baseline: null };
  }

  const baselineUpdate: TickValidationBaselineUpdate = {
    user_id: player.user_id,
    money,
    game_tick: player.game_tick,
  };
  if (baselines === null) return { flagged: false, baseline: null };

  const baseline = baselines.get(player.user_id);
  // First observation: record the baseline; nothing to compare yet.
  if (!baseline) return { flagged: false, baseline: baselineUpdate };

  const elapsedTicks = Math.floor(
    ((nowMs - Date.parse(baseline.validatedAt)) / 1000) * player.game_speed,
  );
  // Keep the older baseline until the window is long enough to judge.
  if (!Number.isFinite(elapsedTicks) || elapsedTicks < MIN_ELAPSED_TICKS) {
    return { flagged: false, baseline: null };
  }

  // Cheap gate: money above 1.5x lifetime earnings is impossible legitimately.
  const totalEarned =
    typeof player.total_money_earned === "number" && Number.isFinite(player.total_money_earned)
      ? player.total_money_earned
      : 0;
  if (money <= totalEarned * 1.5) return { flagged: false, baseline: baselineUpdate };

  // Deep check: fetch full state for this one user only.
  const deep = await loadFullStateForUser(player.user_id);
  const state = deep?.full_state as ServerGameData | undefined;
  if (!deep || !state || typeof state.money !== "number" || !Number.isFinite(state.money)) {
    return { flagged: false, baseline: null };
  }

  const maxPossible = computeMaxPossibleMoney(state, elapsedTicks, config, {
    baselineMoney: baseline.money,
  });
  if (!Number.isFinite(maxPossible) || state.money <= maxPossible) {
    return { flagged: false, baseline: { ...baselineUpdate, money: state.money } };
  }

  const ratio = state.money / Math.max(1, maxPossible);
  const percentOver = Math.floor((ratio - 1) * 100);
  const description =
    `[gradual_money_inflation] Money ${state.money.toFixed(2)} exceeds ` +
    `theoretical max ${maxPossible.toFixed(2)} (baseline ${baseline.money.toFixed(2)} ` +
    `at ${baseline.validatedAt}) by ${percentOver}% over ${elapsedTicks} elapsed ticks.`;
  const flagged = await flagSuspicious(
    supabase,
    player.user_id,
    state.money,
    deep.game_tick,
    "money_manipulation",
    description,
  );
  // Advance the baseline only once the flag is recorded, so the same
  // evidence is not re-flagged next run; a failed flag is retried.
  return { flagged, baseline: flagged ? { ...baselineUpdate, money: state.money } : null };
}
/**
 * GET — Health check for monitoring systems.
 */
export function GET(): NextResponse {
  return NextResponse.json({ status: "ok", endpoint: "validate-ticks" });
}

// ============================================
// Phase 5.4 helper: flag a player as suspicious
// via the atomic increment_cheat_flag RPC.
// ============================================
async function flagSuspicious(
  supabase: SupabaseClient,
  userId: string,
  money: number,
  gameTick: number,
  flagType: "money_manipulation" | "negative_money",
  description?: string,
): Promise<boolean> {
  const finalDescription =
    description ?? `[${flagType}] Money=${money}, gameTick=${gameTick}`;
  const { error: flagError } = await supabase.rpc("increment_cheat_flag", {
    p_user_id: userId,
    p_flag_type: flagType,
    p_description: finalDescription,
    p_severity: "high",
  });
  if (flagError) {
    console.error(
      `[Cron] validate-ticks: RPC flag error for ${userId}:`,
      flagError.message,
    );
  }
  // Fire-and-forget audit log
  logActionAsync({
    userId,
    actionType: "tick",
    payload: {
      detection: flagType,
      claimed_money: money,
      game_tick: gameTick,
    },
    gameTick,
    moneyAfter: money,
    isValid: false,
    validationRisk: "high",
    rejectionReason: finalDescription,
  });
  // Counted as flagged only when the cheat flag was actually recorded.
  return !flagError;
}
