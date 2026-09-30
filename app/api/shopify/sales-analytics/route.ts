import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { fetchSalesAnalytics, fetchDailySalesAnalytics, type SalesAnalytics } from "@/lib/shopify";

// Shopify's own Gross Sales/Discounts/Returns/Net Sales/Taxes for a date range
// (ShopifyQL `FROM sales`), for the P&L's Revenue section — see lib/shopify.ts.
// `?by=day` also returns `days` (one entry per date with sales), and the
// totals are then the sum of those days (identical to Shopify's range total).
// The P&L page and Analytics use it so their daily figures add up to the
// statement.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const since = req.nextUrl.searchParams.get("since");
  const until = req.nextUrl.searchParams.get("until");
  if (!since || !until) {
    return NextResponse.json({ error: "since and until query params required (YYYY-MM-DD)" }, { status: 400 });
  }
  if (req.nextUrl.searchParams.get("by") === "day") {
    const days = await fetchDailySalesAnalytics(brand, since, until);
    if (!days) return NextResponse.json({ error: "sales analytics unavailable" }, { status: 502 });
    const keys = ["grossSales", "discounts", "returns", "netSales", "taxes", "totalSales"] as const;
    const totals = Object.fromEntries(keys.map((k) => [k, Math.round(Object.values(days).reduce((s, d) => s + d[k], 0) * 100) / 100])) as unknown as SalesAnalytics;
    return NextResponse.json({ ...totals, days });
  }
  const analytics = await fetchSalesAnalytics(brand, since, until);
  if (!analytics) {
    return NextResponse.json({ error: "sales analytics unavailable" }, { status: 502 });
  }
  return NextResponse.json(analytics);
}
