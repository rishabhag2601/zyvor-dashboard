import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured, V1_PRIORITY } from "../client";

// Assign a specific courier (courier_id from Rate-Calculator) to an order.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { order_id, courier_id } = await req.json();
  if (!order_id || courier_id == null) {
    return NextResponse.json({ error: "order_id and courier_id required" }, { status: 400 });
  }
  const resp = await smPost<{ courier?: string }>("/assign-courier", { order_id, courier_id }, brand, V1_PRIORITY.HIGH);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "assign-courier failed", raw: resp }, { status: 400 });
  }
  await db.shipment.updateMany({
    where: { orderId: order_id },
    data: { courier: resp.data?.courier ?? undefined, courierId: String(courier_id) },
  });
  return NextResponse.json({ ok: true, data: resp.data });
}
