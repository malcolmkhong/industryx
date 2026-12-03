/**
 * Shared admin authentication utility for API routes.
 * Verifies the user's session and checks admin status against the admin_users
 * Supabase table ONLY. There is no env-var fallback: when admin_users cannot
 * be read, nobody is treated as an admin (fail closed).
 *
 * Iteration 2 of the Database Centralization migration (2026-06-20):
 * The admin_users query logic and cache have moved to `@/lib/db/admin/admins`.
 * This file re-exports them (isAdminUserDb, clearAdminCache).
 */

import { createClient } from '@/lib/db/access';
import { NextResponse } from "next/server";
import {
  isAdminUserIdInDb as _isAdminUserIdInDb,
  clearAdminCache as _clearAdminCache,
} from "@/lib/db/admin/admins";

export interface AdminUser {
  id: string;
  email: string | undefined;
}

/**
 * Authoritative async admin check against the admin_users table (Redis-
 * cached). Returns false when the table cannot be read (fail closed).
 */
export async function isAdminUserDb(userId: string): Promise<boolean> {
  return _isAdminUserIdInDb(userId);
}

export function clearAdminCache(): void {
  _clearAdminCache();
}

/**
 * Check whether the currently authenticated user (per request cookies) is an
 * admin. Returns false if not authenticated or not an admin.
 *
 * Single source of truth for "is the current user an admin" — uses the
 * authoritative admin_users table via the cache. Client components should call this through the
 * /api/auth/session/me endpoint (which uses this helper internally) rather than
 * importing server-only Supabase client directly.
 */
export async function isCurrentUserAdmin(): Promise<boolean> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (error || !user) return false;
    return _isAdminUserIdInDb(user.id);
  } catch (err) {
    console.warn('[Auth] isCurrentUserAdmin check failed:', err);
    return false;
  }
}

/**
 * Verify that the current request is from an authenticated admin user.
 * Returns the admin user info on success, or a NextResponse error on failure.
 */
export async function verifyAdmin(): Promise<
  { admin: AdminUser } | { error: NextResponse }
> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user) {
      return {
        error: NextResponse.json(
          { error: "Unauthorized", message: "No valid session found" },
          { status: 401 }
        ),
      };
    }

    // M7 FIX: authoritative admin check via admin_users table only.
    const isAdmin = await isAdminUserDb(user.id);
    if (!isAdmin) {
      return {
        error: NextResponse.json(
          { error: "Forbidden", message: "User is not an admin" },
          { status: 403 }
        ),
      };
    }

    return {
      admin: {
        id: user.id,
        email: user.email,
      },
    };
  } catch (err) {
    console.error("[Auth] Admin verification failed:", err);
    return {
      error: NextResponse.json(
        { error: "Internal Server Error", message: "Auth verification failed" },
        { status: 500 }
      ),
    };
  }
}

/**
 * Add common security headers to a response.
 * Rate limit headers are set by the rate limiter when applied; do not advertise
 * a fixed remaining count that we do not actually track.
 */
export function withSecurityHeaders(
  response: NextResponse | Response
): NextResponse {
  if (response instanceof NextResponse) {
    response.headers.set("X-Content-Type-Options", "nosniff");
    response.headers.set("X-Frame-Options", "DENY");
    response.headers.set("Cache-Control", "no-store");
  }
  return response as NextResponse;
}
