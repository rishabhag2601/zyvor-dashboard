import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { submitTemplate, resubmitTemplate } from "@/lib/whatsapp/metaTemplates";

// POST { key } — DRAFT submits fresh; REJECTED deletes the rejected version
// on Meta first, then resubmits. PENDING/APPROVED can't be re-submitted here.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const { key } = await req.json().catch(() => ({}));
  if (!key) return NextResponse.json({ ok: false, error: "key required" }, { status: 400 });

  const row = await db.waTemplate.findUnique({ where: { brand_key: { brand, key } } });
  if (!row) return NextResponse.json({ ok: false, error: "template not found" }, { status: 404 });

  if (row.status === "DRAFT") {
    const result = await submitTemplate(brand, key);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  }
  if (row.status === "REJECTED") {
    const result = await resubmitTemplate(brand, key);
    return NextResponse.json(result, { status: result.ok ? 200 : 502 });
  }
  return NextResponse.json({ ok: false, error: `Template is ${row.status} — already submitted. Use Refresh status or Resubmit.` }, { status: 400 });
}
