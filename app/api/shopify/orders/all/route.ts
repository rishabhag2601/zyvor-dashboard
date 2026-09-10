import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// Full-history, unscoped-by-date order lookup for P&L's RTO order-matching
// map (app/[store]/pnl/page.tsx) — deliberately separate from
// /api/shopify/orders, which is date-scoped (since/until) for the P&L
// revenue/COGS figures themselves. The RTO match needs the ORIGINAL order's
// price regardless of when it was placed; the P&L date range only scopes the
// RTO *event* date (from the wallet passbook). Using the date-scoped orders
// fetch for this map meant narrowing the P&L range (e.g. via "Load Range")
// could silently drop older orders out of the match and force them back onto
// the ₹700/₹90 fallback — see project_zyvor_pnl_rto_fallback_bug_diagnosed.
// Lean payload (name/totalPrice/lineItems only) since matching is all this
// is used for; full order rows for the visible range still come from the
// existing date-scoped endpoint unchanged.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);

  const rows = await db.order.findMany({
    where: { brand },
    select: { name: true, totalPrice: true, lineItems: true },
  });

  const orders = rows.map((o) => ({
    name: o.name,
    totalPrice: o.totalPrice,
    lineItems: JSON.parse(o.lineItems) as { title: string; quantity: number; productId?: string; sku?: string }[],
  }));

  return NextResponse.json({ orders });
}
