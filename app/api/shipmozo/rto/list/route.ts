import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { RTO_FALLBACK_SELLING_PRICE } from "@/lib/constants";
import { getRtoPassbookSet } from "@/lib/rtoPassbook";

// RTO list for the Shipping "RTO" tab — the set + date basis are computed
// EXACTLY like P&L's RTO Deductions (app/[store]/pnl/page.tsx, the useMemo
// block starting at RTO_DEDUCTED_NARRATION) via the shared getRtoPassbookSet
// helper, so this tab's Total ties to P&L's RTO count for the same range —
// AND to the Report tab's RTO count (app/api/shipmozo/report/route.ts, same
// helper). P&L's own copy stays a client-side useMemo (can't import server
// code) and must still be kept byte-identical to the helper by hand — verify
// by comparing live counts after any edit to either side.
//
// The passbook only gives us orderId + amount/date — everything else
// (customer, AWB, courier, current RTO status, return reason) is enrichment
// joined from the local Shipment/Order tables AFTER the passbook set +
// range are resolved, never used to decide membership or date.

export interface RtoRow {
  trackingId: string; // Shipmozo orderId, e.g. "55063GR1030" — the passbook's own key
  order: string | null; // Shopify order name
  customerName: string | null;
  customerPhone: string | null;
  awb: string | null;
  courier: string | null;
  paymentType: string | null;
  codAmount: number | null;
  status: string | null; // local synced Shipment.status — "rto" | "return_initiated" | other/null if unsynced
  rtoDelivered: boolean;
  returnReasonId: number | null; // only ever set for orders pushed via "Push Return Order" — null for the vast majority of ordinary RTOs, same as before
  customerRequest: string | null;
  reasonComment: string | null;
  eventDate: string; // passbook RTO date (earliest "Order RTO amount Deducted" txnDate) — the date basis, matches P&L
  synced: boolean; // false if no local Shipment row matched this passbook orderId yet
  orderValue: number; // selling price lost to this RTO — SAME logic as P&L's RTO Revenue Reversal (Order.totalPrice, ₹700 fallback if no order/price), summing these across the set must tie to that P&L figure for the same range
}

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const dateFrom = req.nextUrl.searchParams.get("dateFrom");
  const dateTo = req.nextUrl.searchParams.get("dateTo");
  if (!dateFrom || !dateTo) {
    return NextResponse.json({ ok: false, error: "dateFrom/dateTo required" }, { status: 400 });
  }

  const passbookSet = await getRtoPassbookSet(db, brand);

  // Range filter — same inclusive-string-compare semantics as P&L's sumByDateInRange.
  const inRange = [...passbookSet.values()].filter((o) => o.eventDate >= dateFrom && o.eventDate <= dateTo);

  // Enrichment — batched, only for the already-resolved passbook set (not
  // fetched for the full order book), same "join by orderId/name" pattern as
  // /api/shipmozo/shipments and /api/shipmozo/confirmed-shipments.
  const trackingIds = inRange.map((o) => o.trackingId);
  const shipments = trackingIds.length
    ? await db.shipment.findMany({ where: { brand, orderId: { in: trackingIds } } })
    : [];
  const shipmentByTrackingId = new Map(shipments.map((s) => [s.orderId as string, s]));

  const names = shipments.map((s) => s.shopifyOrderName).filter((n): n is string => Boolean(n));
  const orders = names.length
    ? await db.order.findMany({ where: { name: { in: names } }, select: { name: true, customerName: true, phone: true, totalPrice: true } })
    : [];
  const orderByName = new Map(orders.map((o) => [o.name, o]));

  const rows: RtoRow[] = inRange
    .map(({ trackingId, eventDate }) => {
      const s = shipmentByTrackingId.get(trackingId);
      const o = s?.shopifyOrderName ? orderByName.get(s.shopifyOrderName) : undefined;
      // Same two fallback cases as P&L's RTO Revenue Reversal (pnl/page.tsx):
      // no matching Order row at all, or a matched Order with no usable
      // totalPrice — both use the flat ₹700 estimate instead of ₹0/undercounting.
      const orderValue = o?.totalPrice && o.totalPrice > 0 ? o.totalPrice : RTO_FALLBACK_SELLING_PRICE;
      return {
        trackingId,
        order: s?.shopifyOrderName ?? null,
        customerName: o?.customerName ?? null,
        customerPhone: o?.phone ?? null,
        awb: s?.awbNumber ?? null,
        courier: s?.courier ?? null,
        paymentType: s?.paymentType ?? null,
        codAmount: s?.codAmount ?? null,
        status: s?.status ?? null,
        rtoDelivered: s?.rtoDelivered ?? false,
        returnReasonId: s?.returnReasonId ?? null,
        customerRequest: s?.customerRequest ?? null,
        reasonComment: s?.reasonComment ?? null,
        eventDate,
        synced: !!s,
        orderValue,
      };
    })
    .sort((a, b) => b.eventDate.localeCompare(a.eventDate));

  return NextResponse.json({ ok: true, total: rows.length, rows });
}
