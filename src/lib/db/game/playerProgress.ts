/**
 * playerProgress.ts — Centralized DB access for the `player_progress` table.
 *
 * Iteration 8. Read-only access for admin player search and display.
 *
 * Pattern follows the rest of src/lib/db/*: thin wrappers around
 * `getDbClient()` that return plain objects (no Supabase types).
 */

import { getDbClient } from '@/lib/db/access';

export interface PlayerProgressRow {
  user_id: string;
  display_name: string | null;
  // Other columns are intentionally not exposed unless needed.
}

export async function searchPlayerProgressByDisplayName(
  displayName: string,
  limit: number,
): Promise<string[]> {
  const supabase = getDbClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from('player_progress')
    .select('user_id')
    .ilike('display_name', `%${displayName.toLowerCase()}%`)
    .limit(limit);
  return (data ?? []).map((r: { user_id: string }) => r.user_id);
}

export async function listPlayerProgressByIds(
  userIds: string[],
): Promise<PlayerProgressRow[]> {
  if (userIds.length === 0) return [];
  const supabase = getDbClient();
  if (!supabase) return [];
  const { data } = await supabase
    .from('player_progress')
    .select('user_id, display_name')
    .in('user_id', userIds);
  return (data ?? []) as PlayerProgressRow[];
}

/**
 * Get a single player's progress by user_id.
 * Returns the full row or null if not found.
 */
export async function getPlayerProgressByUserId(
  userId: string,
): Promise<PlayerProgressRow | null> {
  const rows = await listPlayerProgressByIds([userId]);
  return rows[0] ?? null;
}