import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { isShipmozoConfigured } from "../../../../client";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { id } = await params;
  const body = await req.json().catch(() => ({}));
  const db = getDb(brand);
  const data: { text?: string; active?: boolean } = {};
  if (typeof body?.text === "string" && body.text.trim()) data.text = body.text.trim();
  if (typeof body?.active === "boolean") data.active = body.active;
  const result = await db.aiTicketRule.updateMany({ where: { id: parseInt(id, 10), brand }, data });
  return NextResponse.json({ ok: result.count > 0 });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { id } = await params;
  const db = getDb(brand);
  await db.aiTicketRule.deleteMany({ where: { id: parseInt(id, 10), brand } });
  return NextResponse.json({ ok: true });
}
