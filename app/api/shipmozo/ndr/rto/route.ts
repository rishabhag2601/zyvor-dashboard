import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { queueNdrAction } from "../../ndr";

// No Shipmozo action endpoint exists for this yet — queues locally.
// See queueNdrAction() / submitNdrActionToShipmozo() in ../../ndr.ts.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { orderId, awb, remarks } = await req.json();
  if (!orderId) {
    return NextResponse.json({ ok: false, error: "orderId required" }, { status: 400 });
  }
  const result = await queueNdrAction({ store: brand, orderId, awb, action: "RTO", notes: remarks });
  return NextResponse.json(result);
}
