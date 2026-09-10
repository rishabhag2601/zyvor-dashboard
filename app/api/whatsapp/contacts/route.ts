import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { displayPhone, normalizePhone } from "@/lib/whatsapp/phone";

// Contact list with consent + last-order info.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const limit = Math.min(parseInt(req.nextUrl.searchParams.get("limit") ?? "200", 10) || 200, 1000);
  const rows = await db.waContact.findMany({ where: { brand }, orderBy: { updatedAt: "desc" }, take: limit });
  return NextResponse.json({
    contacts: rows.map((c) => ({
      phone: displayPhone(c.phone),
      raw: c.phone,
      name: c.name,
      email: c.email,
      optedIn: c.optedIn,
      lastOrderAt: c.lastOrderAt,
    })),
  });
}

// Toggle a contact's opt-in state manually.
export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const { phone, optedIn } = await req.json();
  const p = normalizePhone(phone);
  if (!p) return NextResponse.json({ error: "invalid phone" }, { status: 400 });
  await db.waContact.upsert({
    where: { brand_phone: { brand, phone: p } },
    update: { optedIn: !!optedIn, optOutAt: optedIn ? null : new Date() },
    create: { brand, phone: p, optedIn: !!optedIn, optOutAt: optedIn ? null : new Date() },
  });
  return NextResponse.json({ ok: true });
}
