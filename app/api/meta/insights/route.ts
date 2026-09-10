import { NextRequest, NextResponse } from "next/server";
import { getDb, mainDb } from "@/lib/db";
import { seedDailyMetric } from "@/lib/dailyMetric";
import { MOCK_META_INSIGHTS, MOCK_DAILY_DATA } from "@/lib/data";
import { getActiveBrand } from "@/lib/activeStore";
import type { StoreId } from "@/lib/stores";

async function seedMetrics() {
  const byDate: Record<string, {
    metaSpend: number; impressions: number; clicks: number;
    ctr: number; purchases: number; roas: number;
    shopifyOrders: number; shopifyRevenue: number;
  }> = {};

  for (const d of MOCK_DAILY_DATA) {
    byDate[d.date] = {
      metaSpend: d.metaSpend, impressions: 0, clicks: 0,
      ctr: 0, purchases: 0, roas: 0,
      shopifyOrders: d.shopifyOrders, shopifyRevenue: d.shopifyRevenue,
    };
  }
  for (const m of MOCK_META_INSIGHTS) {
    if (!byDate[m.date]) byDate[m.date] = {
      metaSpend: 0, impressions: 0, clicks: 0, ctr: 0, purchases: 0, roas: 0,
      shopifyOrders: 0, shopifyRevenue: 0,
    };
    byDate[m.date].impressions = m.impressions;
    byDate[m.date].clicks = m.clicks;
    byDate[m.date].ctr = m.ctr;
    byDate[m.date].purchases = m.purchases;
    byDate[m.date].roas = m.roas;
  }

  for (const [date, v] of Object.entries(byDate)) {
    await seedDailyMetric(date, "towish", v);
  }
}

export async function GET(req: NextRequest) {
  const sinceParam = req.nextUrl.searchParams.get("since");
  const untilParam = req.nextUrl.searchParams.get("until");
  // Default to the active store; ?brand=all aggregates every store, ?brand=X overrides.
  const rawBrand = req.nextUrl.searchParams.get("brand") ?? (await getActiveBrand());
  const brandParam = rawBrand === "all" ? null : rawBrand;
  const days = parseInt(req.nextUrl.searchParams.get("days") ?? "365", 10);
  // Use IST date — meta-sync and client both use IST; UTC would lag by 5h30m and exclude today's rows.
  const todayIST = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const since = sinceParam ?? new Date(Date.now() + 5.5 * 60 * 60 * 1000 - days * 86400000).toISOString().slice(0, 10);
  const until = untilParam ?? todayIST;

  const whereClause = {
    date: { gte: since, lte: until },
    ...(brandParam ? { brand: brandParam } : {}),
  };
  // brandParam null ("all") aggregates across every brand's DB, not just the active one.
  const dbs = brandParam ? [getDb(brandParam as StoreId)] : [mainDb, getDb("zyvor")];
  const fetchRows = async () =>
    (await Promise.all(dbs.map((d) => d.dailyMetric.findMany({
      where: whereClause,
      orderBy: [{ date: "asc" }, { brand: "asc" }],
    })))).flat().sort((a, b) => a.date.localeCompare(b.date) || a.brand.localeCompare(b.brand));

  let rows = await fetchRows();

  if (rows.length === 0) {
    await seedMetrics();
    rows = await fetchRows();
  }

  // When aggregating all brands, merge rows by date
  type AggRow = {
    date: string; metaSpend: number; impressions: number; reach: number; clicks: number;
    ctr: number; purchases: number; roas: number;
    shopifyOrders: number; shopifyRevenue: number; shopifyQuantity: number;
  };
  const aggByDate: Record<string, AggRow> = {};
  for (const r of rows) {
    if (!aggByDate[r.date]) {
      aggByDate[r.date] = {
        date: r.date, metaSpend: 0, impressions: 0, reach: 0, clicks: 0,
        ctr: 0, purchases: 0, roas: 0,
        shopifyOrders: 0, shopifyRevenue: 0, shopifyQuantity: 0,
      };
    }
    const agg = aggByDate[r.date];
    agg.metaSpend     += r.metaSpend;
    agg.impressions   += r.impressions;
    agg.reach         += r.reach;
    agg.clicks        += r.clicks;
    agg.purchases     += r.purchases;
    agg.shopifyOrders += r.shopifyOrders;
    agg.shopifyRevenue += r.shopifyRevenue;
    agg.shopifyQuantity += r.shopifyQuantity;
    // CTR and ROAS are recalculated from totals below
  }

  const aggRows = Object.values(aggByDate).sort((a, b) => a.date.localeCompare(b.date));
  for (const agg of aggRows) {
    agg.ctr  = agg.impressions > 0 ? (agg.clicks / agg.impressions) * 100 : 0;
    agg.roas = agg.metaSpend > 0 ? agg.shopifyRevenue / agg.metaSpend : 0;
  }

  const insights = aggRows.map((m) => ({
    date: m.date, spend: m.metaSpend, impressions: m.impressions, reach: m.reach,
    clicks: m.clicks, ctr: m.ctr, purchases: m.purchases, roas: m.roas,
  }));

  const daily = aggRows.map((m) => ({
    date: m.date, metaSpend: m.metaSpend,
    shopifyOrders: m.shopifyOrders, shopifyRevenue: m.shopifyRevenue,
    shopifyQuantity: m.shopifyQuantity,
  }));

  return NextResponse.json({ source: "db", insights, daily });
}
