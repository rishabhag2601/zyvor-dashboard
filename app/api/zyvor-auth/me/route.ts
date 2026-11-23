import { NextResponse } from "next/server";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { parseModules, ALL_MODULES } from "@/lib/zyvorAuth";
import { mainDb } from "@/lib/db";
import { disabledModules } from "@/lib/zyvorAccess";
import { isLegacyAuthBrand } from "@/lib/zyvorAuth";
import { isStoreLive } from "@/lib/storeStatus";
import { ONBOARDING_LOCKED_MODULES, type ModuleKey } from "@/lib/zyvorModules";

export async function GET() {
  const user = await getZyvorSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const isAdmin = user.role === "admin";
  const allowed = isAdmin ? ALL_MODULES.map((m) => m.key) : parseModules(user.modules);
  // Signup stores: drop the modules the store doesn't have (middleware
  // refuses them anyway). Zyvor and Towish keep their list as before.
  const modules = isLegacyAuthBrand(user.brand) ? allowed : allowed.filter((m) => !disabledModules(user.brand).has(m));
  // Signup stores: what the menu shows locked ("Unlock after onboarding"):
  // the modules the store doesn't have yet, plus Meta Ads and WhatsApp until
  // the store is LIVE. Zyvor and Towish never get locked items.
  let locked: ModuleKey[] = [];
  if (!isLegacyAuthBrand(user.brand)) {
    const live = await isStoreLive(user.brand);
    locked = allowed.filter((m) => disabledModules(user.brand).has(m) || (!live && ONBOARDING_LOCKED_MODULES.has(m)));
  }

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
    locked,
    aiCallingEnabled,
  });
}
