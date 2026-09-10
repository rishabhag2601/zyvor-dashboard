import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured, V1_PRIORITY } from "../client";

// Schedule a courier pickup for orders without automatic pickup scheduling.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { order_id } = await req.json();
  if (!order_id) return NextResponse.json({ error: "order_id required" }, { status: 400 });

  const resp = await smPost<{ courier?: string; awb_number?: string; lr_number?: string }>("/schedule-pickup", { order_id }, brand, V1_PRIORITY.HIGH);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "schedule-pickup failed", raw: resp }, { status: 400 });
  }
  await db.shipment.updateMany({
    where: { orderId: order_id },
    data: {
      pickupScheduled: true,
      courier: resp.data?.courier ?? undefined,
      awbNumber: resp.data?.awb_number ?? undefined,
      lrNumber: resp.data?.lr_number ?? undefined,
      status: "pickup_scheduled",
    },
  });
  return NextResponse.json({ ok: true, data: resp.data });
}
