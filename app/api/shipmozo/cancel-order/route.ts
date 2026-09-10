import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured, V1_PRIORITY } from "../client";

// Cancel an existing order (requires order_id + awb_number).
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { order_id, awb_number } = await req.json();
  if (!order_id || !awb_number) {
    return NextResponse.json({ error: "order_id and awb_number required" }, { status: 400 });
  }
  const resp = await smPost("/cancel-order", { order_id, awb_number }, brand, V1_PRIORITY.HIGH);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "cancel-order failed", raw: resp }, { status: 400 });
  }
  await db.shipment.updateMany({
    where: { orderId: order_id },
    data: { status: "cancelled", statusUpdatedAt: new Date() },
  });
  return NextResponse.json({ ok: true, data: resp.data });
}
