import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { generateManifest, resolveShimozoInternalId } from "../../order-management";

// Bulk manifest — same webparex endpoint as the single-row Manifest action
// (generateManifest already accepts an id array), just called with every
// Action-table-checked shipment's internal id in one request instead of one.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const { shipmentIds } = await req.json().catch(() => ({}));
  if (!Array.isArray(shipmentIds) || shipmentIds.length === 0) {
    return NextResponse.json({ ok: false, error: "No orders selected" }, { status: 400 });
  }

  const shipments = await db.shipment.findMany({ where: { id: { in: shipmentIds.map(Number) }, brand } });

  const ids: number[] = [];
  const failed: { shipmentId: number; order: string | null; reason: string }[] = [];
  for (const shipment of shipments) {
    try {
      const internalId = await resolveShimozoInternalId(db, shipment);
      if (!internalId) failed.push({ shipmentId: shipment.id, order: shipment.shopifyOrderName, reason: "Could not resolve Shimozo internal id" });
      else ids.push(internalId);
    } catch (err) {
      failed.push({ shipmentId: shipment.id, order: shipment.shopifyOrderName, reason: err instanceof Error ? err.message : String(err) });
    }
  }

  if (ids.length === 0) {
    return NextResponse.json({ ok: false, error: "No selected order resolved to a Shimozo internal id", failed }, { status: 400 });
  }

  try {
    const result = await generateManifest(ids);
    return NextResponse.json({ ok: result.ok, message: result.message, url: result.url, count: ids.length, failed });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err), failed }, { status: 502 });
  }
}
