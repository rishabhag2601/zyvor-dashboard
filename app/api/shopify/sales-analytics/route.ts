import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { fetchSalesAnalytics } from "@/lib/shopify";

// Shopify's own Gross Sales/Discounts/Returns/Net Sales/Taxes for a date range
// (ShopifyQL `FROM sales`), for the P&L's Revenue section — see lib/shopify.ts.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const since = req.nextUrl.searchParams.get("since");
  const until = req.nextUrl.searchParams.get("until");
  if (!since || !until) {
    return NextResponse.json({ error: "since and until query params required (YYYY-MM-DD)" }, { status: 400 });
  }
  const analytics = await fetchSalesAnalytics(brand, since, until);
  if (!analytics) {
    return NextResponse.json({ error: "sales analytics unavailable" }, { status: 502 });
  }
  return NextResponse.json(analytics);
}
