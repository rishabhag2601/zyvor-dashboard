import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { isShipmozoConfigured } from "../../../client";

// Groundwork for future auto-reply graduation (Part 4 of the build spec) —
// persists an enabled flag + scope (which situationTags would be eligible),
// via the existing generic Setting KV table. IMPORTANT: nothing in this
// codebase currently reads these keys to actually auto-post a reply — no
// such code path exists yet. This route only lets the UI show/persist the
// toggle state ahead of that future work; it has zero effect on sending.
const enabledKey = (brand: string) => `${brand}:ai-ticket:auto-reply-enabled`;
const scopeKey = (brand: string) => `${brand}:ai-ticket:auto-reply-scope`;

export async function GET() {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const db = getDb(brand);
  const [enabledRow, scopeRow] = await Promise.all([
    db.setting.findUnique({ where: { key: enabledKey(brand) } }),
    db.setting.findUnique({ where: { key: scopeKey(brand) } }),
  ]);
  let scope: string[] = [];
  try {
    scope = scopeRow ? JSON.parse(scopeRow.value) : [];
  } catch { /* leave empty */ }
  return NextResponse.json({ ok: true, enabled: enabledRow?.value === "true", scope });
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const body = await req.json().catch(() => ({}));
  const db = getDb(brand);
  const enabled = Boolean(body?.enabled);
  const scope = Array.isArray(body?.scope) ? body.scope.filter((s: unknown) => typeof s === "string") : [];
  await Promise.all([
    db.setting.upsert({ where: { key: enabledKey(brand) }, create: { key: enabledKey(brand), value: String(enabled) }, update: { value: String(enabled) } }),
    db.setting.upsert({ where: { key: scopeKey(brand) }, create: { key: scopeKey(brand), value: JSON.stringify(scope) }, update: { value: JSON.stringify(scope) } }),
  ]);
  return NextResponse.json({ ok: true, enabled, scope });
}
