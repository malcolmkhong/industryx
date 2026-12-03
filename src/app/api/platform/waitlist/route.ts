// src/app/api/platform/waitlist/route.ts
// Waitlist submission endpoint. Creates waitlist_entries + support_tickets
// (reuses existing support system — admin sees it in /admin/support).

import { NextResponse, type NextRequest } from "next/server";
import { getDbClient } from '@/lib/db/access';

export async function POST(request: NextRequest) {
  let body: { email?: string; name?: string; source?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const email = body.email?.trim();
  const name = body.name?.trim() || undefined;
  const source = body.source?.trim() || 'waitlist_page';

  if (!email) {
    return NextResponse.json({ error: 'Email is required' }, { status: 400 });
  }

  const supabase = getDbClient();
  if (!supabase) {
    return NextResponse.json({ error: 'Service unavailable' }, { status: 503 });
  }

  const { data, error } = await supabase.rpc('submit_waitlist', {
    p_email: email,
    p_name: name ?? null,
    p_source: source,
  });

  if (error) {
    // The RPC raises one user-facing validation message; anything else is
    // a server/DB failure whose text must not reach the public client.
    if (error.message === 'Invalid email format') {
      return NextResponse.json({ error: 'Invalid email format' }, { status: 400 });
    }
    console.error('[/api/platform/waitlist] submit_waitlist failed:', error.message);
    return NextResponse.json({ error: 'Service unavailable' }, { status: 503 });
  }

  return NextResponse.json({ success: true, ...(data?.[0] ?? {}) });
}
