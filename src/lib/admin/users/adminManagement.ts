import { NextResponse } from "next/server";
import { clearAdminCache, type AdminUser } from "@/lib/auth/admin";
import { logAdminAction, isAdminAuditLogError, adminAuditFailureResponse } from "@/lib/auth/admin-helpers";
import {
  findAdminIdByUserId,
  insertAdmin,
  isAdminsAvailable,
  listAdmins,
} from "@/lib/db/admin/admins";

const VALID_ADMIN_ROLES = ["admin", "super_admin", "viewer"] as const;
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AddAdminBody {
  userId?: unknown;
  email?: unknown;
  role?: unknown;
}

export async function listAdminUsers(): Promise<NextResponse> {
  try {
    if (!isAdminsAvailable()) {
      return NextResponse.json(
        { error: "Service temporarily unavailable - database not configured" },
        { status: 503 },
      );
    }

    // Admin identity comes ONLY from admin_users (no env-var admins).
    const dbAdmins = await listAdmins();
    const allAdmins = (dbAdmins || []).map((admin: Record<string, unknown>) => ({
      id: admin.id,
      userId: admin.user_id,
      email: admin.email,
      role: admin.role,
      addedBy: admin.added_by,
      createdAt: admin.created_at,
      source: "db" as const,
    }));

    return NextResponse.json({
      data: allAdmins,
      total: allAdmins.length,
    });
  } catch (err) {
    console.error("[Admin/Admins] Error listing admins:", err);
    return NextResponse.json(
      { error: "Internal Server Error", message: "Failed to list admins" },
      { status: 500 },
    );
  }
}

export async function addAdminUser(
  caller: AdminUser,
  body: unknown,
): Promise<NextResponse> {
  const parsed = parseAddAdminBody(body);
  if (!parsed.ok) return parsed.response;

  try {
    if (!isAdminsAvailable()) {
      return NextResponse.json(
        { error: "Service temporarily unavailable - database not configured" },
        { status: 503 },
      );
    }

    const existing = await findAdminIdByUserId(parsed.data.userId);
    if (existing) {
      return NextResponse.json(
        { error: "Conflict", message: "User is already an admin" },
        { status: 409 },
      );
    }

    const data = await insertAdmin({
      user_id: parsed.data.userId,
      email: parsed.data.email ?? "",
      role: parsed.data.role,
      added_by: caller.id,
    });

    if (!data) {
      return NextResponse.json(
        { error: "Database Error", message: "Failed to insert admin" },
        { status: 500 },
      );
    }

    await logAdminAction({
      adminId: caller.id,
      actionType: "add_admin",
      targetUserId: parsed.data.userId,
      details: { role: parsed.data.role, email: parsed.data.email },
    });

    clearAdminCache();

    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    if (isAdminAuditLogError(err)) return adminAuditFailureResponse(err);
    console.error("[Admin/Admins] Error adding admin:", err);
    return NextResponse.json(
      { error: "Internal Server Error", message: "Failed to add admin" },
      { status: 500 },
    );
  }
}

function parseAddAdminBody(body: unknown):
  | {
      ok: true;
      data: { userId: string; email: string | null; role: "admin" | "super_admin" | "viewer" };
    }
  | { ok: false; response: NextResponse } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return validationError("userId is required and must be a string");
  }

  const { userId, email, role } = body as AddAdminBody;
  if (typeof userId !== "string") {
    return validationError("userId is required and must be a string");
  }

  if (!UUID_RE.test(userId)) {
    return validationError("userId must be a valid UUID");
  }

  return {
    ok: true,
    data: {
      userId,
      email: typeof email === "string" && email.length > 0 ? email : null,
      role:
        typeof role === "string" && isValidAdminRole(role)
          ? role
          : "admin",
    },
  };
}

function isValidAdminRole(
  role: string,
): role is "admin" | "super_admin" | "viewer" {
  return VALID_ADMIN_ROLES.includes(
    role as (typeof VALID_ADMIN_ROLES)[number],
  );
}

function validationError(message: string): { ok: false; response: NextResponse } {
  return {
    ok: false,
    response: NextResponse.json(
      { error: "Validation Error", message },
      { status: 400 },
    ),
  };
}
