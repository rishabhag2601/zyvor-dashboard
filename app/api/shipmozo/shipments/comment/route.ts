import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// Per-order call-center notes — internal only, never synced to Shopify/Shipmozo.
// One comment per order, overwritten on each save.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const { orderId, comment, updatedBy } = body;

  if (!orderId || typeof orderId !== "string") return NextResponse.json({ error: "orderId required" }, { status: 400 });
  if (typeof comment !== "string") return NextResponse.json({ error: "comment must be a string" }, { status: 400 });

  const trimmed = comment.trim();
  if (!trimmed) {
    await db.orderComment.deleteMany({ where: { brand, orderName: orderId } });
    return NextResponse.json({ comment: null });
  }

  const saved = await db.orderComment.upsert({
    where: { brand_orderName: { brand, orderName: orderId } },
    create: { brand, orderName: orderId, comment: trimmed, updatedBy: updatedBy || null },
    update: { comment: trimmed, updatedBy: updatedBy || null },
  });
  return NextResponse.json({ comment: { comment: saved.comment, updatedAt: saved.updatedAt } });
}
