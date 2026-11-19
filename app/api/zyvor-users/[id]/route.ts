import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { defaultModulesForRole, serializeModules, ADMIN_ONLY_MODULES, type ModuleKey } from "@/lib/zyvorAuth";
import { unindexStoreUser } from "@/lib/storeUsers";

async function requireAdmin() {
  const user = await getZyvorSessionUser();
  if (!user || user.role !== "admin") return null;
  return user;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function countActiveAdmins(db: any, excludeId?: number): Promise<number> {
  return db.zyvorUser.count({
    where: { role: "admin", status: "active", ...(excludeId ? { id: { not: excludeId } } : {}) },
  });
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const id = Number((await params).id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const db = getDb(admin.brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target = await (db as any).zyvorUser.findUnique({ where: { id } });
  if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

  const body = await req.json().catch(() => ({}));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const data: Record<string, any> = {};

  const nextRole: string = typeof body.role === "string" && ["admin", "employee"].includes(body.role) ? body.role : target.role;
  const nextStatus: string = typeof body.status === "string" && ["active", "disabled"].includes(body.status) ? body.status : target.status;

  // Never let the system end up with zero active admins — that's a genuine
  // lockout with no self-service way back in short of re-running the seed
  // script against a live DB.
  const losingAdminAccess = target.role === "admin" && (nextRole !== "admin" || nextStatus !== "active");
  if (losingAdminAccess && (await countActiveAdmins(db, target.id)) === 0) {
    return NextResponse.json({ error: "Can't remove the last active admin" }, { status: 400 });
  }

  if (typeof body.role === "string") data.role = nextRole;
  if (typeof body.status === "string") data.status = nextStatus;

  if (Array.isArray(body.modules)) {
    const requested = (body.modules as ModuleKey[]).filter((m) => !ADMIN_ONLY_MODULES.has(m));
    data.modules = serializeModules(requested);
  } else if (typeof body.role === "string" && body.role !== target.role) {
    // Role changed with no explicit module list supplied — reset to that
    // role's template rather than keep a stale list from the old role.
    data.modules = serializeModules(defaultModulesForRole(nextRole as "admin" | "employee"));
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const updated = await (db as any).zyvorUser.update({ where: { id }, data });
  return NextResponse.json({ id: updated.id, email: updated.email, role: updated.role, status: updated.status });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdmin();
  if (!admin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const id = Number((await params).id);
  if (!Number.isInteger(id)) return NextResponse.json({ error: "Invalid id" }, { status: 400 });

  const db = getDb(admin.brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const target = await (db as any).zyvorUser.findUnique({ where: { id } });
  if (!target) return NextResponse.json({ error: "User not found" }, { status: 404 });

  if (target.role === "admin" && (await countActiveAdmins(db, target.id)) === 0) {
    return NextResponse.json({ error: "Can't remove the last active admin" }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (db as any).zyvorUser.delete({ where: { id } });
  await unindexStoreUser(admin.brand, target.email);
  return NextResponse.json({ ok: true });
}
