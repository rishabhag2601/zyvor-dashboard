import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { cancelShimozoOrder } from "../../shipment-cancel";
import { resolveShimozoInternalId } from "../../order-management";

// Only these local statuses may be cancelled here — mirrors the frontend's
// own gating (defense in depth: a stray/racing request still gets rejected
// server-side even if the UI somehow let a stale button through).
const CANCELLABLE_STATUSES = new Set(["new_order", "pickup_scheduled"]);

// Real, irreversible cancel against the Shimozo panel. Body: { shipmentId }
// (our own Shipment.id, not orderId/AWB). Always writes a ShipmentCancelLog
// row — success or failure — before responding, so there's an audit trail
// even when Shimozo rejects the request.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }

  const body = await req.json().catch(() => ({}));
  const shipmentId = Number(body?.shipmentId);
  const cancelChannelOrder = body?.cancelChannelOrder === true;
  if (!shipmentId) return NextResponse.json({ ok: false, error: "shipmentId required" }, { status: 400 });

  const shipment = await db.shipment.findUnique({ where: { id: shipmentId } });
  if (!shipment || shipment.brand !== brand) {
    return NextResponse.json({ ok: false, error: "Shipment not found" }, { status: 404 });
  }
  if (!CANCELLABLE_STATUSES.has(shipment.status)) {
    return NextResponse.json({ ok: false, error: `Order is "${shipment.status}" — only new / pickup-scheduled orders can be cancelled.` }, { status: 409 });
  }

  let shimozoInternalId: number | null;
  try {
    shimozoInternalId = await resolveShimozoInternalId(db, shipment);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 502 });
  }
  if (!shimozoInternalId) {
    return NextResponse.json({ ok: false, error: "Could not resolve this order's Shimozo internal id — a targeted panel lookup found no match. It may never have been pushed to Shimozo." }, { status: 400 });
  }

  try {
    const result = await cancelShimozoOrder({ shimozoInternalId, cancelChannelOrder });
    await db.shipmentCancelLog.create({
      data: {
        brand, shipmentId: shipment.id, orderName: shipment.shopifyOrderName, shimozoId: shipment.orderId,
        status: result.ok ? "SUCCESS" : "FAILED",
        responseNote: `${cancelChannelOrder ? "[shipment+Shopify] " : "[shipment only] "}${result.message}`,
      },
    });
    if (!result.ok) {
      // Shimozo didn't confirm — never mark locally cancelled on a rejected call.
      return NextResponse.json({ ok: false, error: result.message }, { status: 502 });
    }
    // Mirror the panel's own flow: re-reflect the order as cancelled locally
    // right after a confirmed cancel, same as it re-fetches the list.
    const updated = await db.shipment.update({
      where: { id: shipment.id },
      data: { status: "cancelled", statusUpdatedAt: new Date(), lastSynced: new Date() },
    });
    return NextResponse.json({ ok: true, status: updated.status, message: result.message, cancelChannelOrder });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db.shipmentCancelLog.create({
      data: { brand, shipmentId: shipment.id, orderName: shipment.shopifyOrderName, shimozoId: shipment.orderId, status: "FAILED", responseNote: message },
    });
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
