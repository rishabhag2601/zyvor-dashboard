import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

const OUTCOMES = ["ORDER_CONFIRMED", "ORDER_CANCEL", "NOT_REACHABLE"];

// COD call-center log — internal only, never synced to Shopify/Shipmozo.
// Upserts the 1st or 2nd call outcome for an order.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const { orderId, callNumber, outcome, calledBy } = body;

  if (!orderId || typeof orderId !== "string") return NextResponse.json({ error: "orderId required" }, { status: 400 });
  if (![1, 2].includes(Number(callNumber))) return NextResponse.json({ error: "callNumber must be 1 or 2" }, { status: 400 });
  if (!OUTCOMES.includes(outcome)) return NextResponse.json({ error: "invalid outcome" }, { status: 400 });

  const call = await db.orderCall.upsert({
    where: { brand_orderName_callNumber: { brand, orderName: orderId, callNumber: Number(callNumber) } },
    create: { brand, orderName: orderId, callNumber: Number(callNumber), outcome, calledBy: calledBy || null },
    update: { outcome, calledAt: new Date(), calledBy: calledBy || null },
  });
  return NextResponse.json({ call });
}
