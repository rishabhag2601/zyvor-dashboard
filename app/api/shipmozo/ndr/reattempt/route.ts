import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { queueNdrAction } from "../../ndr";

// Raises a real webparex support ticket (category: Reattempt shipment).
// See queueNdrAction() / raiseReattemptTicket() in ../../ndr.ts.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { orderId, awb, addressNotes } = await req.json();
  if (!orderId) {
    return NextResponse.json({ ok: false, error: "orderId required" }, { status: 400 });
  }
  const result = await queueNdrAction({ store: brand, orderId, awb, action: "REATTEMPT", notes: addressNotes });
  return NextResponse.json(result);
}
