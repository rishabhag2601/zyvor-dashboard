import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { bulkAssignCourier, resolveShimozoInternalId } from "../../order-management";
import { fetchAndReconcilePickupPending } from "../../print-labels";

// Bulk courier assign — ONE webparex call books every selected order against
// the SAME chosen courier (see order-management.ts's bulkAssignCourier for
// the request/response detail and why the response is parsed defensively).
//
// This route never writes bulk-assign's own (unconfirmed-shape) response
// into the DB as "booked" — real state only ever comes from
// fetchAndReconcilePickupPending, the same trusted webparex reconcile the
// Print Labels tab already relies on. Every courier in the processing
// catalog reports pickups_automatically_scheduled:"YES", so a real
// successful assign lands in that pickup-pending list within this same
// request — the reconcile call below picks it up immediately (no cron
// wait), and the order naturally drops out of Confirmed Shipment's query
// (status "new_order" + courierId null) once its real status/courier/AWB
// land locally.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }

  const body = await req.json().catch(() => ({}));
  const shipmentIds: number[] = Array.isArray(body.shipmentIds) ? body.shipmentIds.map(Number) : [];
  const courierCompanyServiceTypeId = Number(body.courierCompanyServiceTypeId);
  const pickupAddressId = Number(body.pickupAddressId);
  const returnAddressId = Number(body.returnAddressId || body.pickupAddressId);

  if (shipmentIds.length === 0) return NextResponse.json({ ok: false, error: "No orders selected" }, { status: 400 });
  if (!courierCompanyServiceTypeId) return NextResponse.json({ ok: false, error: "No courier selected" }, { status: 400 });
  if (!pickupAddressId) return NextResponse.json({ ok: false, error: "No pickup address selected" }, { status: 400 });

  const shipments = await db.shipment.findMany({ where: { id: { in: shipmentIds }, brand } });

  const targets: { shipmentId: number; internalId: number }[] = [];
  const unresolved: { shipmentId: number; order: string | null; reason: string }[] = [];
  for (const shipment of shipments) {
    try {
      const internalId = await resolveShimozoInternalId(db, shipment);
      if (!internalId) unresolved.push({ shipmentId: shipment.id, order: shipment.shopifyOrderName, reason: "Could not resolve this order's Shimozo internal id" });
      else targets.push({ shipmentId: shipment.id, internalId });
    } catch (err) {
      unresolved.push({ shipmentId: shipment.id, order: shipment.shopifyOrderName, reason: err instanceof Error ? err.message : String(err) });
    }
  }

  if (targets.length === 0) {
    return NextResponse.json({ ok: false, error: "None of the selected orders resolved to a Shimozo internal id", unresolved }, { status: 400 });
  }

  const submittedAt = Date.now();
  try {
    const result = await bulkAssignCourier(targets, courierCompanyServiceTypeId, pickupAddressId, returnAddressId);

    // Best-effort, non-fatal — a reconcile failure shouldn't hide the
    // bulk-assign result itself (the assign may well have succeeded even if
    // this follow-up read fails).
    let reconciled = 0;
    try {
      const r = await fetchAndReconcilePickupPending(brand);
      reconciled = r.rows.length;
    } catch (err) {
      console.error("[bulk-assign-courier] post-assign reconcile failed:", err instanceof Error ? err.message : err);
    }

    // submittedAt/targetShipmentIds let the caller poll bulk-assign-status
    // for the REAL result — webparex's bulk-assign is an async batch (see
    // that route's comment); this route's own `result.rows` is often just an
    // optimistic aggregate, not a confirmed per-order verdict.
    return NextResponse.json({ ok: result.ok, message: result.message, rows: result.rows, unresolved, reconciled, submittedAt, targetShipmentIds: targets.map((t) => t.shipmentId) });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err), unresolved }, { status: 502 });
  }
}
