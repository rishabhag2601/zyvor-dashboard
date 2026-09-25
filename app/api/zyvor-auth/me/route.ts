import { NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { parseModules, ALL_MODULES } from "@/lib/zyvorAuth";
import { mainDb } from "@/lib/db";

export async function GET() {
  const user = await getZyvorSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const isAdmin = user.role === "admin";
  const modules = isAdmin ? ALL_MODULES.map((m) => m.key) : parseModules(user.modules);

  // Feature flag for the AI Calling module (Zyvor-only) — lets an admin
  // switch the whole module off store-wide even for admins who have it in
  // their module list, without touching RBAC. Setting lives in mainDb per
  // this codebase's shared-Setting-table convention (see CLAUDE.md's
  // Architecture section), brand-prefixed even though only Zyvor uses it.
  // AI Calling exists for Zyvor only (Towish orders are prepaid / partly paid).
  const flagRow = user.brand === "zyvor" ? await mainDb.setting.findUnique({ where: { key: "zyvor:ai_calling_enabled" } }) : null;
  const aiCallingEnabled = flagRow?.value === "true";

  return NextResponse.json({
    id: user.id,
    email: user.email,
    role: user.role,
    brand: user.brand,
    modules,
    aiCallingEnabled,
  });
}
