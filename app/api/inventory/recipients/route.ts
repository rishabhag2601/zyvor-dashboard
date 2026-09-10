import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { normalizePhone, displayPhone } from "@/lib/whatsapp/phone";

// WhatsApp numbers that receive Inventory/Meta-balance ops alerts (all
// numbers in the list get every alert). Zyvor-only, managed from the
// Inventory page's Alerts section.
export async function GET() {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ error: "Inventory module is Zyvor-only" }, { status: 403 });
  }
  const db = getDb(brand);
  const rows = await db.waAlertRecipient.findMany({ where: { brand }, orderBy: { createdAt: "asc" } });
  return NextResponse.json({ recipients: rows.map((r) => ({ ...r, display: displayPhone(r.phone) })) });
}

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ error: "Inventory module is Zyvor-only" }, { status: 403 });
  }
  const db = getDb(brand);
  const body = await req.json().catch(() => ({}));
  const phone = normalizePhone(body?.phone);
  if (!phone) {
    return NextResponse.json({ ok: false, error: "Invalid phone number — include country code, e.g. 91XXXXXXXXXX" }, { status: 400 });
  }

  const row = await db.waAlertRecipient.upsert({
    where: { brand_phone: { brand, phone } },
    update: { label: body?.label ?? "" },
    create: { brand, phone, label: body?.label ?? "" },
  });
  return NextResponse.json({ ok: true, recipient: { ...row, display: displayPhone(row.phone) } });
}

export async function DELETE(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ error: "Inventory module is Zyvor-only" }, { status: 403 });
  }
  const db = getDb(brand);
  const { id } = await req.json().catch(() => ({}));
  if (!id) return NextResponse.json({ ok: false, error: "id required" }, { status: 400 });
  await db.waAlertRecipient.deleteMany({ where: { brand, id: Number(id) } });
  return NextResponse.json({ ok: true });
}
