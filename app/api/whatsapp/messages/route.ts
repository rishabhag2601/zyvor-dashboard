import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { displayPhone } from "@/lib/whatsapp/phone";

// Recent message log (delivery feed). Supports ?status= and ?limit=.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const status = req.nextUrl.searchParams.get("status");
  const limit = Math.min(parseInt(req.nextUrl.searchParams.get("limit") ?? "100", 10) || 100, 500);
  const rows = await db.waMessage.findMany({
    where: { brand, ...(status ? { status } : {}) },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  return NextResponse.json({
    messages: rows.map((m) => ({
      id: m.id,
      phone: displayPhone(m.contactPhone),
      direction: m.direction,
      templateKey: m.templateKey,
      trigger: m.trigger,
      orderName: m.orderName,
      status: m.status,
      error: m.error,
      body: m.body,
      createdAt: m.createdAt,
    })),
  });
}
