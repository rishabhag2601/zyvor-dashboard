import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { indexStoreUser } from "@/lib/storeUsers";
import { hashPassword, defaultModulesForRole, serializeModules, parseModules, type ModuleKey } from "@/lib/zyvorAuth";

// Middleware already blocks non-admins from ever reaching /api/zyvor-users,
// but every handler re-checks role itself too — this module manages
// everyone's access, so it doesn't get to rely on just one layer.
async function requireAdmin() {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return null;
  return user;
}

export async function GET() {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const db = getDb(admin.brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const users = await (db as any).zyvorUser.findMany({ orderBy: { createdAt: "asc" } });
  return NextResponse.json({
    users: users.map((u: { id: number; email: string; name: string | null; role: string; status: string; modules: string; passwordHash: string | null; createdAt: Date; lastLoginAt: Date | null }) => ({
      id: u.id,
      email: u.email,
      name: u.name,
      role: u.role,
      status: u.status,
      modules: u.role === "admin" ? null : parseModules(u.modules),
      hasPassword: u.passwordHash != null,
      createdAt: u.createdAt,
      lastLoginAt: u.lastLoginAt,
    })),
  });
}

export async function POST(req: NextRequest) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const name = typeof body.name === "string" && body.name.trim() ? body.name.trim() : null;
  const password = typeof body.password === "string" ? body.password : "";
  const role = body.role === "admin" ? "admin" : "employee";
  const requestedModules: ModuleKey[] | undefined = Array.isArray(body.modules) ? body.modules : undefined;

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: "A valid email is required" }, { status: 400 });
  }
  // Password is optional — leave blank to create an OTP-only user (email-code
  // login only, no password). If provided at all, it must meet the length bar.
  if (password && password.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters" }, { status: 400 });
  }

  const db = getDb(admin.brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existing = await (db as any).zyvorUser.findUnique({ where: { email } });
  if (existing) return NextResponse.json({ error: "A user with this email already exists" }, { status: 409 });

  const modules = requestedModules ?? defaultModulesForRole(role);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const user = await (db as any).zyvorUser.create({
    data: {
      email,
      name,
      passwordHash: password ? await hashPassword(password) : null,
      role,
      status: "active",
      modules: serializeModules(role === "admin" ? defaultModulesForRole("admin") : modules),
      createdBy: admin.id,
    },
  });

  await indexStoreUser(admin.brand, email); // so /login finds a signup store's new user
  return NextResponse.json({ id: user.id, email: user.email, role: user.role }, { status: 201 });
}
