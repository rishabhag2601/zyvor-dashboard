import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { getBulkAssignActivityLog, type WebparexActivityLogRow } from "../../order-management";
import { fetchAndReconcilePickupPending } from "../../print-labels";
import { toISTDateOnly, parseIstWebparexDatetime } from "../../webparex-client";

// Polled by BulkAssignCourierModal every few seconds after a bulk-assign
// submit. webparex's bulk-assign is an async batch (its own activity-log
// entry is a CSV job, confirmed live 2026-09-05) — this route reads that
// same activity-log to find the ONE row this submit produced, then
// cross-checks the actually-selected shipments' local state (after a fresh
// reconcile) to name the specific orders that failed. See
// order-management.ts's getBulkAssignActivityLog / bulkAssignCourier for the
// endpoint detail.
//
// Matching a row to THIS submit (not a stale earlier bulk-assign): the
// activity-log gives no submit id to key off, so match by total_record ===
// the exact count of orders THIS submit sent, restricted to rows whose
// uploaded_at is at/after `since` (the server timestamp captured right
// before the webparex call was made) minus a small clock-skew tolerance.
// When several same-size batches land close together (e.g. two 7-order
// submits within a minute) this picks the earliest one at/after `since` —
// the one this submit itself produced.
const CLOCK_SKEW_TOLERANCE_MS = 20_000;

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ status: "error", error: "not_configured" }, { status: 503 });
  }

  const body = await req.json().catch(() => ({}));
  const since = Number(body.since);
  const expectedTotal = Number(body.expectedTotal);
  const shipmentIds: number[] = Array.isArray(body.shipmentIds) ? body.shipmentIds.map(Number) : [];
  if (!since || !expectedTotal || shipmentIds.length === 0) {
    return NextResponse.json({ status: "error", error: "since, expectedTotal and shipmentIds are required" }, { status: 400 });
  }

  const dateFrom = toISTDateOnly(new Date(since));
  const dateTo = toISTDateOnly(new Date());

  let rows: WebparexActivityLogRow[];
  try {
    rows = await getBulkAssignActivityLog(dateFrom, dateTo);
  } catch (err) {
    return NextResponse.json({ status: "error", error: err instanceof Error ? err.message : String(err) });
  }

  const candidates = rows
    .filter((r) => r.totalRecord === expectedTotal)
    .map((r) => ({ r, ts: parseIstWebparexDatetime(r.uploadedAt) }))
    .filter((c): c is { r: WebparexActivityLogRow; ts: Date } => c.ts !== null && c.ts.getTime() >= since - CLOCK_SKEW_TOLERANCE_MS)
    .sort((a, b) => a.ts.getTime() - b.ts.getTime());

  const match = candidates[0]?.r;
  if (!match || match.status !== "COMPLETED") {
    return NextResponse.json({ status: "pending" });
  }

  // Best-effort refresh before the per-order check — a reconcile failure
  // shouldn't block reporting the real valid/invalid counts we already have.
  try {
    await fetchAndReconcilePickupPending(brand);
  } catch (err) {
    console.error("[bulk-assign-status] post-completion reconcile failed:", err instanceof Error ? err.message : err);
  }

  const shipments = await db.shipment.findMany({ where: { id: { in: shipmentIds }, brand } });
  const shipmentById = new Map(shipments.map((s) => [s.id, s]));
  const failed = shipmentIds
    .map((id) => shipmentById.get(id))
    .filter((s): s is NonNullable<typeof s> => !!s && s.status === "new_order" && s.courierId === null)
    .map((s) => ({ shipmentId: s.id, order: s.shopifyOrderName }));

  return NextResponse.json({
    status: "completed",
    totalRecord: match.totalRecord,
    validRecord: match.validRecord,
    invalidRecord: match.invalidRecord,
    uploadedAt: match.uploadedAt,
    failed,
  });
}
