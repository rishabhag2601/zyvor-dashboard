import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { getCourierProcessingCatalog } from "../../order-management";

// Account-wide courier catalog for the Confirmed Shipment bulk-assign picker
// (webparex /customer/order/processing — see order-management.ts for the
// 2026-08-25 live-capture note). Static list, no per-order args needed.
export async function GET() {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  try {
    const { ok, couriers } = await getCourierProcessingCatalog();
    return NextResponse.json({ ok, couriers });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
