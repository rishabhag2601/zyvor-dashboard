import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { getOrderProducts, resolveShimozoInternalId } from "../../order-management";

// Step 1 of the Invoice action — fetch this order's products so the popup
// can show editable HSN/GST fields per product before generating the invoice.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { shipmentId } = await req.json().catch(() => ({}));
  const shipment = await db.shipment.findUnique({ where: { id: Number(shipmentId) } });
  if (!shipment || shipment.brand !== brand) {
    return NextResponse.json({ ok: false, error: "Shipment not found" }, { status: 404 });
  }

  let internalId: number | null;
  try {
    internalId = await resolveShimozoInternalId(db, shipment);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
  if (!internalId) {
    return NextResponse.json({ ok: false, error: "Could not resolve this order's Shimozo internal id — not found in a targeted panel lookup." }, { status: 400 });
  }

  try {
    const result = await getOrderProducts(internalId);
    return NextResponse.json({ ...result, internalId });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
}
