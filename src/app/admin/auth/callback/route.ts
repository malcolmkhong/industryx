import { NextResponse } from "next/server";
import { createClient, getDbClient } from '@/lib/db/access';

/**
 * Only same-origin absolute paths are allowed as the post-login target.
 * Rejects protocol-relative ("//host"), backslash tricks and values that
 * would change the URL authority when appended to the origin
 * (e.g. "@evil.com").
 */
function safeNextPath(raw: string | null): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) {
    return "/admin";
  }
  return raw;
}

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const next = safeNextPath(searchParams.get("next"));

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error) {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (user) {
        // Admin identity comes ONLY from the admin_users table (no env-var
        // fallback). Direct table query (not is_game_admin RPC) because
        // auth.uid() returns NULL for service role clients, which would make
        // the RPC always return false. Service role bypasses RLS, so this
        // read is safe. Fail closed when the client is not configured.
        const serviceRoleClient = getDbClient();
        if (!serviceRoleClient) {
          console.error("[AdminCallback] service-role client not configured — denying access");
          return NextResponse.redirect(`${origin}/admin/login?error=auth_failed`);
        }

        const { data: adminRecord, error: adminError } = await serviceRoleClient
          .from("admin_users")
          .select("user_id, role")
          .eq("user_id", user.id)
          .maybeSingle();

        if (adminError || !adminRecord) {
          console.warn(
            `[AdminCallback] User ${user.id} not in admin_users — denying access`
          );
          return NextResponse.redirect(new URL("/admin/forbidden", request.url));
        }

        // Authorized admin → redirect to admin dashboard
        return NextResponse.redirect(`${origin}${next}`);
      }
    }
  }

  // If code exchange failed or no code, redirect to login with error
  return NextResponse.redirect(`${origin}/admin/login?error=auth_failed`);
}
