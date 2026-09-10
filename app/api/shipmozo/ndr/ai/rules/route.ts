import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { isShipmozoConfigured } from "../../../client";

// User-defined standing rules fed into every draft prompt (Part 3 of the
// build spec, e.g. "if address issue -> ask them to reattempt with corrected
// pincode"). Simple ordered list, active toggle — see AiTicketRule model.
export async function GET() {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const db = getDb(brand);
  const rules = await db.aiTicketRule.findMany({ where: { brand }, orderBy: { createdAt: "asc" } });
  return NextResponse.json({ ok: true, rules });
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const body = await req.json().catch(() => ({}));
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return NextResponse.json({ ok: false, error: "text required" }, { status: 400 });
  const db = getDb(brand);
  const rule = await db.aiTicketRule.create({ data: { brand, text } });
  return NextResponse.json({ ok: true, rule });
}
