// ============================================
// FACTORY DOMINION — Cloudflare Cron Worker
// Global Market Tick Processor
// ============================================
// Runs every 60 seconds via Cloudflare Cron.
// 1. Reads aggregate player pressure from Supabase
// 2. Runs market simulation via marketEngine.js
// 3. Sends events to newsgenerator worker for AI news
// 4. Stores updated prices + news in Supabase
// 5. Clears the pressure pool
// ============================================

import { tick, createInitialPrices } from "./shared/marketEngine.js";
import { fetchNowIsoMs } from "./shared/serverTime.js";
import { resolveGlobalMarketEventTick } from "./shared/globalMarketEventScheduler.js";

// ── Config ──────────────────────────────────────────────
const SUPABASE_URL = "https://wkkzqtseqwcyyyezroqq.supabase.co";
const NEWS_WORKER_URL = "https://newsgenerator.malcolmkhong.workers.dev";

// ── Default market definition (seed prices) ────────────
// This is used ONLY on first tick when the table is empty.
// After that, prices evolve from previous tick.
const DEFAULT_RESOURCES = [
  { resource: "iron", basePrice: 10 },
  { resource: "copper", basePrice: 8 },
  { resource: "coal", basePrice: 6 },
  { resource: "oil", basePrice: 15 },
  { resource: "sand", basePrice: 4 },
  { resource: "lithium", basePrice: 20 },
  { resource: "ironPlate", basePrice: 25 },
  { resource: "copperWire", basePrice: 22 },
  { resource: "plastic", basePrice: 15 },
  { resource: "steel", basePrice: 40 },
  { resource: "circuit", basePrice: 80 },
  { resource: "engine", basePrice: 150 },
  { resource: "battery", basePrice: 70 },
  { resource: "gear", basePrice: 50 },
  { resource: "aiChip", basePrice: 600 },
  { resource: "robotics", basePrice: 2500 },
];

const worker = {
  // ── Cron trigger ─────────────────────────────────
  async scheduled(event, env, ctx) {
    console.log("[MarketTick] Cron fired");
    const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!supabaseKey) {
      console.error("[MarketTick] Missing SUPABASE_SERVICE_ROLE_KEY");
      return;
    }

    try {
      await processTick(supabaseKey);
    } catch (err) {
      console.error("[MarketTick] Error:", err?.message || err);
    }
  },

  // ── HTTP handler (for manual trigger / debug) ──────
  // POST requires `Authorization: Bearer <MARKET_TICK_SECRET>` (T5). Fails
  // closed: 503 when the secret is not configured, 401 when missing/wrong.
  async fetch(request, env) {
    if (request.method === "GET") {
      return Response.json({ status: "ok", message: "Market tick worker" });
    }
    if (request.method === "POST") {
      const expected = env?.MARKET_TICK_SECRET;
      if (typeof expected !== "string" || expected.length === 0) {
        console.error("[MarketTick] MARKET_TICK_SECRET not configured; refusing POST");
        return Response.json({ error: "Service not configured" }, { status: 503 });
      }
      const header = request.headers.get("authorization") || "";
      const provided = header.startsWith("Bearer ") ? header.slice(7) : "";
      if (!provided || !(await secretsEqual(provided, expected))) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
      const supabaseKey = env.SUPABASE_SERVICE_ROLE_KEY;
      if (!supabaseKey) {
        return Response.json({ error: "Missing key" }, { status: 500 });
      }
      try {
        const result = await processTick(supabaseKey);
        return Response.json(result, { status: result?.skipped ? 503 : 200 });
      } catch (err) {
        return Response.json({ error: err.message }, { status: 500 });
      }
    }
    return Response.json({ error: "Method not allowed" }, { status: 405 });
  },
};

export default worker;

// Constant-time secret comparison: hash both sides to fixed-length SHA-256
// digests, then compare every byte without early exit (no length leak).
async function secretsEqual(a, b) {
  const enc = new TextEncoder();
  const [da, db] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const va = new Uint8Array(da);
  const vb = new Uint8Array(db);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

// ── Tick Processor ───────────────────────────────────
//
// Per the architecture rules:
//   - Cloudflare EXECUTES the simulation (marketEngine.tick() is the engine)
//   - Supabase VALIDATES + PERSISTS (via the apply_market_tick RPC, the gate)
//
// This worker no longer writes server_market_state directly. Every market
// tick must go through the apply_market_tick RPC which validates bounds,
// increments the tick atomically, writes history, and clears the pressure
// pool — all in one transaction.

// Returns the state row, or null when the read failed (non-2xx, bad body or
// missing row). A failed read MUST skip the tick: treating it as "no prices"
// would reseed DEFAULT_RESOURCES and submit p_tick=1 (audit A12).
async function fetchState(headers) {
  let res;
  try {
    res = await fetch(
      `${SUPABASE_URL}/rest/v1/server_market_state?id=eq.1&select=tick,prices,volatility,circuit_breakers,active_global_event,global_event_cooldown_until,global_event_next_check_at`,
      { headers: { ...headers, Accept: "application/json" } },
    );
  } catch (err) {
    console.error("[MarketTick] state read threw:", err?.message || err);
    return null;
  }
  if (!res.ok) {
    console.error("[MarketTick] state read failed: HTTP", res.status);
    return null;
  }
  const rows = await res.json().catch(() => null);
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || typeof row !== "object" || !Number.isSafeInteger(row.tick) || row.tick < 0) {
    console.error("[MarketTick] state read returned no valid row");
    return null;
  }
  return row;
}

// Global-event schedule + templates. Failures return null; the scheduler then
// carries the stored event state forward without starting a new event.
async function fetchRows(headers, path) {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      headers: { ...headers, Accept: "application/json" },
    });
    if (!res.ok) return null;
    const rows = await res.json();
    return Array.isArray(rows) ? rows : null;
  } catch {
    return null;
  }
}

async function fetchGlobalEventRuntime(headers) {
  const [scheduleRows, templateRows] = await Promise.all([
    fetchRows(
      headers,
      "global_market_event_schedule?id=eq.global&select=id,check_interval_seconds,trigger_chance,max_active_events,cooldown_seconds",
    ),
    fetchRows(
      headers,
      "game_config_event_templates?scope=eq.global_market&is_active=eq.true&select=id,name,description,icon,scope,is_active,selection_weight,duration_unit,duration_min,duration_max,effects",
    ),
  ]);
  return { scheduleRow: scheduleRows?.[0] ?? null, templateRows };
}
async function fetchPressure(headers) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/market_player_pressure?select=resource,buy_volume,sell_volume`,
    { headers: { ...headers, Accept: "application/json" } },
  );
  const rows = await res.json();
  const pressure = {};
  for (const row of rows || []) {
    if (!pressure[row.resource])
      pressure[row.resource] = { buyVol: 0, sellVol: 0 };
    pressure[row.resource].buyVol += row.buy_volume || 0;
    pressure[row.resource].sellVol += row.sell_volume || 0;
  }
  return pressure;
}

async function callApplyMarketTick(headers, payload) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/apply_market_tick`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const msg = errBody?.message || `HTTP ${res.status}`;
    throw new Error(`apply_market_tick RPC failed: ${msg}`);
  }
  return res.json();
}

async function fetchAINews(events) {
  try {
    const res = await fetch(NEWS_WORKER_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ events: events.slice(0, 8) }),
    });
    if (res.ok) {
      const data = await res.json();
      return data.headlines || [];
    }
  } catch (err) {
    console.warn("[MarketTick] AI news fetch failed:", err.message);
  }
  // Fallback: template news
  return events.slice(0, 5).map((e) => ({
    title: `${e.resource} Market Update`,
    description: `${e.resource} prices moved ${e.delta} due to ${e.context.cause}.`,
    affectedResources: [e.resource],
  }));
}

async function persistNews(headers, news) {
  if (!news || news.length === 0) return;
  // Phase 6: source `updated_at` from the authoritative Postgres
  // `now_iso` RPC via fetchNowIsoMs rather than from the worker
  // wall clock. The Next.js side reads the same RPC, so the two
  // halves of the system cannot disagree on the timestamp.
  const nowMs = await fetchNowIsoMs(SUPABASE_URL, headers);
  if (!Number.isFinite(nowMs)) {
    console.warn("[MarketTick] persistNews: fetchNowIsoMs failed; skipping");
    return;
  }
  const updatedAt = new Date(nowMs).toISOString();
  await fetch(`${SUPABASE_URL}/rest/v1/server_market_state?id=eq.1`, {
    method: "PATCH",
    headers: { ...headers, Prefer: "return=minimal" },
    body: JSON.stringify({ news, updated_at: updatedAt }),
  });
}

async function processTick(supabaseKey) {
  const headers = {
    apikey: supabaseKey,
    Authorization: `Bearer ${supabaseKey}`,
    "Content-Type": "application/json",
  };

  // 1. Read current state (read-only — direct REST is fine). Skip on failure.
  const state = await fetchState(headers);
  if (!state) {
    return { skipped: true, reason: "state_unavailable" };
  }

  // 1b. Authoritative DB time for the global-event lifecycle. Skip on failure
  //     (never fall back to the worker clock).
  const nowMs = await fetchNowIsoMs(SUPABASE_URL, headers);
  if (!Number.isFinite(nowMs)) {
    console.error("[MarketTick] now_iso unavailable; skipping tick");
    return { skipped: true, reason: "server_time_unavailable" };
  }

  // 2. Aggregate player pressure
  const pressure = await fetchPressure(headers);

  // 3. Initialize prices if first tick (row exists but has no prices yet)
  let prices = state.prices || [];
  if (!Array.isArray(prices) || prices.length === 0) {
    prices = createInitialPrices(DEFAULT_RESOURCES);
  }

  // 4. Run simulation LOCALLY — Cloudflare EXECUTES (per Rule 1)
  const result = tick(
    prices,
    pressure,
    state.volatility || 0,
    state.circuit_breakers || {},
  );

  // 4b. Advance the global market event lifecycle at DB time.
  const runtime = await fetchGlobalEventRuntime(headers);
  const globalEvent = resolveGlobalMarketEventTick({
    state,
    scheduleRow: runtime.scheduleRow,
    templateRows: runtime.templateRows,
    nowMs,
    random: Math.random,
  });
  if (globalEvent.degraded) {
    console.warn("[MarketTick] global event scheduler degraded:", globalEvent.reason);
  }

  // 5. Persist via Supabase RPC — the validated gate (Rule 1). Payload keys
  //    match apply_market_tick(8 args) from migration 20260718202318.
  const newTick = state.tick + 1;
  try {
    await callApplyMarketTick(headers, {
      p_tick: newTick,
      p_prices: result.prices,
      p_events: result.events,
      p_volatility: result.volatility,
      p_breakers: result.breakers,
      p_active_global_event: globalEvent.activeEvent,
      p_global_event_cooldown_until: globalEvent.cooldownUntil,
      p_global_event_next_check_at: globalEvent.nextCheckAt,
    });
  } catch (err) {
    console.error("[MarketTick] RPC rejected tick", newTick, ":", err.message);
    // Don't retry — next cron tick will compute against fresh state.
    return {
      tick: newTick,
      events: 0,
      headlines: 0,
      volatility: result.volatility,
      error: err.message,
    };
  }
  // 6. Generate AI news (informational, separate from market state)
  const news = result.events.length > 0 ? await fetchAINews(result.events) : [];

  // 7. Persist news (separate from market state — no RPC needed, low-risk)
  await persistNews(headers, news);

  console.log(
    `[MarketTick] tick=${newTick} events=${result.events.length} headlines=${news.length}`,
  );

  return {
    tick: newTick,
    events: result.events.length,
    headlines: news.length,
    volatility: result.volatility,
  };
}
