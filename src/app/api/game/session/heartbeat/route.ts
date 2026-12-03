// ============================================
// IndustriaX: Game Heartbeat API
// POST endpoint for session tracking
// LEAN MVP — no PII, no player_progress update.
// Heartbeat tracks presence only. It must not advance server tick cursors.
//
// SERVER_TIME_AUDIT A10: every timestamp this route writes or returns comes
// from the authoritative Postgres clock (`now_iso()` via getServerNowISO).
// `serverTime` is handed to clients "for sync", and `last_heartbeat_at` /
// `profiles.last_active` / `disconnected_at` are compared against DB `now()`
// by cleanup crons, so a drifted host clock must never leak into them.
// When the DB clock is unreadable the route fails closed (503, SEC-002).
// Responses are per-user and time-sensitive: always `Cache-Control: no-store`.
// ============================================

import { NextResponse } from "next/server";
import { getDbClient } from '@/lib/db/access';
import { verifyAuth } from "@/lib/auth/verifyAuth";
import { checkRateLimit, RATE_LIMITS } from "@/lib/auth/rateLimiter";
import { getServerNowISO, type TimeClient } from "@/lib/auth/serverTime";

const NO_STORE = { "Cache-Control": "no-store" } as const;

// Generic client-facing error. Raw DB error text is logged server-side only
// and never returned (it can leak schema/constraint details).
function unavailable(error: string, code: string): NextResponse {
  return NextResponse.json(
    { error, code },
    { status: 503, headers: NO_STORE },
  );
}

async function readDbNow(supabase: TimeClient): Promise<string | null> {
  try {
    return await getServerNowISO(supabase);
  } catch (err) {
    console.error("[Heartbeat] DB clock unavailable:", err);
    return null;
  }
}

// ─── Main POST Handler ──────────────────────────────────────────────────

export async function POST(request: Request) {
  // ✅ Auth check
  const auth = await verifyAuth();
  if (!auth.success) return auth.response;

  // ✅ Rate limit (heartbeats can be frequent — 60/min)
  const rateLimitResponse = await checkRateLimit(
    auth.userId,
    RATE_LIMITS.presence,
    "/api/game/session/heartbeat",
  );
  if (rateLimitResponse) return rateLimitResponse;

  try {
    await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const supabase = getDbClient();
  if (!supabase) {
    return unavailable("Service temporarily unavailable — database not configured", "DB_UNAVAILABLE");
  }

  const now = await readDbNow(supabase);
  if (!now) {
    return NextResponse.json(
      { error: "Server time unavailable", code: "SERVER_TIME_UNAVAILABLE" },
      { status: 503, headers: NO_STORE },
    );
  }

  // Upsert session (lean: no session_token, no client_ip, no user_agent)
  const { error: sessionError } = await supabase.from("player_sessions").upsert(
    {
      user_id: auth.userId,
      is_online: true,
      last_heartbeat_at: now,
      disconnected_at: null,
    },
    { onConflict: "user_id" },
  );

  if (sessionError) {
    console.error("[Heartbeat] Session upsert failed:", sessionError.message);
    return unavailable("Presence tracking unavailable", "PRESENCE_UNAVAILABLE");
  }

  // Bump profiles.last_active so cleanup_orphan_anon_users can tell
  // active players from abandoned ones. Fail-closed: if presence tracking
  // is broken, the cleanup cron and admin dashboards will diverge from
  // reality, so we surface the failure the same way as the session write.
  const { error: profileError } = await supabase
    .from("profiles")
    .update({ last_active: now })
    .eq("id", auth.userId);

  if (profileError) {
    console.error("[Heartbeat] profile last_active update failed:", profileError.message);
    return unavailable("Presence tracking unavailable", "PRESENCE_UNAVAILABLE");
  }

  // Return the authoritative DB time for client sync
  return NextResponse.json({ ok: true, serverTime: now }, { headers: NO_STORE });
}

// ─── DELETE Handler — Disconnect ────────────────────────────────────────

export async function DELETE(_request: Request) {
  const auth = await verifyAuth();
  if (!auth.success) return auth.response;

  const supabase = getDbClient();
  if (!supabase) {
    return unavailable("Service temporarily unavailable — database not configured", "DB_UNAVAILABLE");
  }

  const now = await readDbNow(supabase);
  if (!now) {
    return NextResponse.json(
      { error: "Server time unavailable", code: "SERVER_TIME_UNAVAILABLE" },
      { status: 503, headers: NO_STORE },
    );
  }

  // Mark session as offline. SEC-002: a failed write must not be reported
  // as a successful disconnect (the session would stay is_online=true).
  const { error } = await supabase
    .from("player_sessions")
    .update({
      is_online: false,
      disconnected_at: now,
    })
    .eq("user_id", auth.userId)
    .eq("is_online", true);

  if (error) {
    console.error("[Heartbeat] disconnect update failed:", error.message);
    return unavailable("Presence tracking unavailable", "PRESENCE_UNAVAILABLE");
  }

  return NextResponse.json({ ok: true, disconnected: true }, { headers: NO_STORE });
}
