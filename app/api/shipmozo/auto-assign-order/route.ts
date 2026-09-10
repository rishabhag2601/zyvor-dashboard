import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured, V1_PRIORITY } from "../client";

// Auto-assign a courier based on the panel's Auto-Assign settings.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { order_id } = await req.json();
  if (!order_id) return NextResponse.json({ error: "order_id required" }, { status: 400 });

  const resp = await smPost<{ awb_number?: string; courier_company?: string; courier_company_service?: string }>("/auto-assign-order", { order_id }, brand, V1_PRIORITY.HIGH);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? resp.data?.["error" as never] ?? "auto-assign failed", raw: resp }, { status: 400 });
  }
  await db.shipment.updateMany({
    where: { orderId: order_id },
    data: {
      awbNumber: resp.data?.awb_number ?? undefined,
      courier: resp.data?.courier_company ?? undefined,
      courierService: resp.data?.courier_company_service ?? undefined,
    },
  });
  return NextResponse.json({ ok: true, data: resp.data });
}
