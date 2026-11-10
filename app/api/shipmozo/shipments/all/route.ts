import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isPartialPaid } from "@/lib/paymentType";

// Unpaginated shipment fetch for P&L (app/[store]/pnl/page.tsx) — deliberately
// separate from /api/shipmozo/shipments, which defaults to page=1/limit=50
// for the Shipments tab's UI. P&L needs the COMPLETE shipment set to build its
// RTO order-matching map (WalletTransaction.orderId -> Shipment.orderId ->
// Shipment.shopifyOrderName -> Order.name) — calling the paginated route
// silently capped that map at 50/1587 rows, so RTO orders past the default
// page fell through to the ₹700/₹90 fallback even when a real Shipment+Order
// row with a real price existed (see project_zyvor_pnl_rto_fallback_bug_diagnosed
// memory). No date filter here on purpose — the match must hold regardless of
// whatever date range the P&L page's own picker is set to; that picker only
// scopes the RTO *event* date (from the passbook), not the original order
// date, so a narrowed range must not narrow this lookup table too.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);

  const shipments = await db.shipment.findMany({
    where: { brand, provider: "shipmozo" },
    select: {
      id: true,
      orderId: true,
      bigshipOrderId: true,
      provider: true,
      shopifyOrderName: true,
      awbNumber: true,
      status: true,
      rtoDelivered: true,
      courier: true,
      shippingCost: true,
      orderDate: true,
      statusUpdatedAt: true,
      lastSynced: true,
      paymentType: true,
      orderTags: true,
    },
  });

  const result = shipments.map((s) => ({
    id: s.id,
    trackingId: s.orderId ?? s.bigshipOrderId,
    provider: s.provider,
    shopifyOrderName: s.shopifyOrderName,
    awbNumber: s.awbNumber,
    status: s.status,
    rtoDelivered: s.rtoDelivered,
    courier: s.courier,
    shippingCost: s.shippingCost,
    orderDate: s.orderDate,
    statusUpdatedAt: s.statusUpdatedAt,
    lastSynced: s.lastSynced,
    paymentType: s.paymentType, // PREPAID | COD, for Analytics' Prepaid vs COD card
    partialPaid: isPartialPaid(s.paymentType, s.orderTags), // COD + PPCOD tag, shown as Partial Paid
  }));

  return NextResponse.json({ shipments: result, total: result.length });
}
