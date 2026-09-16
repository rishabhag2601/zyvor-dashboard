import { NextRequest, NextResponse } from "next/server";
import { mainDb } from "@/lib/db";

// Feature flag for the whole AI Calling module (Zyvor-only) — separate from
// the RBAC module gate (lib/zyvorModules.ts's ADMIN_ONLY_MODULES). RBAC
// controls WHO can reach the module; this flag controls whether the module
// does anything at all, so an admin can kill-switch real outbound calling
// without touching anyone's permissions. Setting lives in mainDb, same
// shared-Setting-table convention every other brand-prefixed flag uses (see
// CLAUDE.md's Architecture section) — the route itself is still gated to
// the "ai-calling" module by lib/zyvorAccess.ts, so only an admin reaches it.
const FLAG_KEY = "zyvor:ai_calling_enabled";

export async function GET() {
  const row = await mainDb.setting.findUnique({ where: { key: FLAG_KEY } });
  return NextResponse.json({ enabled: row?.value === "true" });
}

export async function PATCH(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const enabled = body.enabled === true;
  await mainDb.setting.upsert({
    where: { key: FLAG_KEY },
    create: { key: FLAG_KEY, value: String(enabled) },
    update: { value: String(enabled) },
  });
  return NextResponse.json({ ok: true, enabled });
}
