import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// Manual override for Part 2's edge case: an order that needs a fresh label
// without its AWB having changed (labelPrintedAwb === awbNumber still holds,
// so the automatic re-book detection doesn't fire on its own). Clears the
// printed state so it reappears under "Not Printed" and gets picked up by
// the next Generate Labels run.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const { shipmentId } = await req.json().catch(() => ({}));
  if (typeof shipmentId !== "number") {
    return NextResponse.json({ ok: false, error: "shipmentId required" }, { status: 400 });
  }
  await db.shipment.update({
    where: { id: shipmentId },
    data: { labelPrintedAt: null, labelPrintedAwb: null },
  });
  return NextResponse.json({ ok: true });
}
