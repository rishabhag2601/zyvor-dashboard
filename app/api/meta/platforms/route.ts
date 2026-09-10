import { NextRequest, NextResponse } from "next/server";
import { getDb, mainDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import type { StoreId } from "@/lib/stores";

// GET /api/meta/platforms?days=30&brand=towish|shukham|all
// Where sales come from — spend/purchases split by Meta publisher_platform
// (facebook, instagram, audience_network, messenger) for the given date range.
export async function GET(req: NextRequest) {
  const sinceParam = req.nextUrl.searchParams.get("since");
  const untilParam = req.nextUrl.searchParams.get("until");
  const rawBrand = req.nextUrl.searchParams.get("brand") ?? (await getActiveBrand());
  const brandParam = rawBrand === "all" ? null : rawBrand;
  const days = parseInt(req.nextUrl.searchParams.get("days") ?? "365", 10);
  const todayIST = new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const since = sinceParam ?? new Date(Date.now() + 5.5 * 60 * 60 * 1000 - days * 86400000).toISOString().slice(0, 10);
  const until = untilParam ?? todayIST;
  // brandParam null ("all") aggregates across every brand's DB, not just the active one.
  const dbs = brandParam ? [getDb(brandParam as StoreId)] : [mainDb, getDb("zyvor")];

  const rows = (await Promise.all(dbs.map((d) => d.metaPlatformInsight.findMany({
    where: {
      date: { gte: since, lte: until },
      ...(brandParam ? { brand: brandParam } : {}),
    },
  })))).flat();

  type Agg = { platform: string; spend: number; impressions: number; clicks: number; purchases: number };
  const byPlatform: Record<string, Agg> = {};
  for (const r of rows) {
    if (!byPlatform[r.platform]) {
      byPlatform[r.platform] = { platform: r.platform, spend: 0, impressions: 0, clicks: 0, purchases: 0 };
    }
    const agg = byPlatform[r.platform];
    agg.spend += r.spend;
    agg.impressions += r.impressions;
    agg.clicks += r.clicks;
    agg.purchases += r.purchases;
  }

  const platforms = Object.values(byPlatform)
    .map((p) => ({
      ...p,
      ctr: p.impressions > 0 ? (p.clicks / p.impressions) * 100 : 0,
      cpm: p.impressions > 0 ? (p.spend / p.impressions) * 1000 : 0,
    }))
    .sort((a, b) => b.spend - a.spend);

  return NextResponse.json({ platforms });
}
