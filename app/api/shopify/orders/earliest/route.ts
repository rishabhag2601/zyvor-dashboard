import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { toISTDate } from "@/lib/format";

// Real earliest Order.createdAt for the active brand — used by the P&L page
// to clamp the "All-time" preset's analytics query span (see
// project_zyvor_pnl_alltime_revenue_method_diagnosed / _fixed memory).
// DateRangePicker's "all" preset hardcodes SINCE 2000-01-01 as a harmless UI
// default, but sending that literal date to Shopify's ShopifyQL sales query
// costs the ENTIRE per-window analytics rate-limit bucket (1000/1000,
// confirmed live) since ShopifyQL's cost scales with the span of days
// queried, not data volume — so it reliably throttles and the P&L page
// silently falls back to a cruder GST-inclusive estimate. Clamping the
// "since" sent to Shopify to the real earliest order date keeps the query
// span (and cost) proportional to actual history, dynamically, so it stays
// correct as more data accrues and needs no re-hardcoding per brand.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);

  const result = await db.order.aggregate({ where: { brand }, _min: { createdAt: true } });
  const earliest = result._min.createdAt;

  return NextResponse.json({ earliestDate: earliest ? toISTDate(earliest.toISOString()) : null });
}
