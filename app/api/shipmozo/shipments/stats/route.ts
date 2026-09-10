import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// "In Transit" here must be the exact raw status="in_transit" value, nothing
// broader — this StatCard used to sum in_transit+out_for_delivery+picked_up
// (306) while the status-column filter's "In Transit" option only ever
// matched the single raw value (253/189) since STATUS_MAP gives each raw
// status its own dropdown entry. Same label, two different definitions on
// the same tab (found live 2026-08-27, reported by user). Aligned to the
// single value so both numbers always agree — Out for Delivery/Picked Up
// remain separately visible via their own status-column filter options.

// StatCards (Total/Delivered/In Transit/RTO/Shipping Cost) for the Shipments
// tab — always over the FULL brand+provider set, independent of any active
// filter/page (matches the pre-pagination behavior, where the cards read
// from the unfiltered `shipments` array regardless of the table's filters).
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const where = { brand, provider: "shipmozo" };

  const [total, delivered, inTransit, rto, costAgg] = await Promise.all([
    db.shipment.count({ where }),
    db.shipment.count({ where: { ...where, status: "delivered" } }),
    db.shipment.count({ where: { ...where, status: "in_transit" } }),
    db.shipment.count({ where: { ...where, status: "rto" } }),
    db.shipment.aggregate({ where, _sum: { shippingCost: true } }),
  ]);

  return NextResponse.json({
    total,
    delivered,
    inTransit,
    rto,
    totalShippingCost: costAgg._sum.shippingCost ?? 0,
  });
}
