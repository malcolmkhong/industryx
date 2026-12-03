/**
 * GET /api/admin/system/stats
 * Dashboard aggregate statistics.
 * Iteration 8: routed through db/serverGameState.ts, db/playerActions.ts,
 * db/cheatInvestigations.ts.
 */
import { NextResponse } from "next/server";
import { verifyAdmin, withSecurityHeaders } from "@/lib/auth/admin";
import { checkRateLimit, RATE_LIMITS } from "@/lib/auth/rateLimiter";
import { countPlayersTotal, countLockedPlayers } from "@/lib/db/game/serverGameState";
import {
  countActionsSince,
  countInvalidActionsSince,
  countOnlinePlayers,
} from "@/lib/db/game/playerActions";
import { countOpenCheatInvestigations } from "@/lib/db/admin/cheatInvestigations";
import { getDbClient } from "@/lib/db/access";
import { getCurrentUtcDateISO } from "@/lib/auth/serverTime";

export async function GET() {
  const authResult = await verifyAdmin();
  if ("error" in authResult) {
    return authResult.error;
  }

  const rateLimitResult = await checkRateLimit(
    authResult.admin.id,
    RATE_LIMITS.admin,
    "admin-stats"
  );
  if (rateLimitResult) return rateLimitResult;

  // SERVER_TIME_AUDIT D5: "today" = the current UTC calendar day on the DB
  // clock (now_iso), not host-local midnight. Fail closed without it.
  const supabase = getDbClient();
  const utcDate = supabase ? await getCurrentUtcDateISO(supabase) : null;
  if (!utcDate) {
    return NextResponse.json(
      { error: "Server time unavailable", code: "SERVER_TIME_UNAVAILABLE" },
      { status: 503 },
    );
  }
  const todayISO = `${utcDate}T00:00:00.000Z`;

  const [
    total_players,
    online_players,
    open_investigations,
    locked_accounts,
    total_actions_today,
    invalid_actions_today,
  ] = await Promise.all([
    countPlayersTotal(),
    countOnlinePlayers(),
    countOpenCheatInvestigations(),
    countLockedPlayers(),
    countActionsSince(todayISO),
    countInvalidActionsSince(todayISO),
  ]);

  const response = NextResponse.json({
    data: {
      total_players,
      online_players,
      open_investigations,
      locked_accounts,
      total_actions_today,
      invalid_actions_today,
    },
  });
  response.headers.set("Cache-Control", "private, max-age=30");
  return withSecurityHeaders(response);
}