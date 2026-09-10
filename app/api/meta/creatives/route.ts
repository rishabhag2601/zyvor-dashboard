import { NextRequest, NextResponse } from "next/server";
import { getDb, mainDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import type { StoreId } from "@/lib/stores";

// GET /api/meta/creatives?days=30&brand=towish|shukham|all
// Which ad creatives (video vs image vs carousel) are driving sales — joins
// per-ad performance (MetaAdHealth, summed over the range) against creative
// type/thumbnail (MetaCreative, synced separately via "↻ Sync Creatives").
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

  const adRows = (await Promise.all(dbs.map((d) => d.metaAdHealth.findMany({
    where: {
      date: { gte: since, lte: until },
      entityType: "ad",
      ...(brandParam ? { brand: brandParam } : {}),
    },
  })))).flat();

  type AdAgg = {
    adId: string; adName: string; brand: string;
    spend: number; impressions: number; clicks: number; purchases: number;
  };
  const byAd: Record<string, AdAgg> = {};
  for (const r of adRows) {
    const key = `${r.brand}:${r.entityId}`;
    if (!byAd[key]) {
      byAd[key] = { adId: r.entityId, adName: r.entityName, brand: r.brand, spend: 0, impressions: 0, clicks: 0, purchases: 0 };
    }
    const agg = byAd[key];
    agg.spend += r.spend;
    agg.impressions += r.impressions;
    agg.clicks += r.clicks;
    agg.purchases += r.purchases;
  }

  const creativeRows = (await Promise.all(dbs.map((d) => d.metaCreative.findMany({
    where: brandParam ? { brand: brandParam } : {},
  })))).flat();
  const creativeByKey: Record<string, (typeof creativeRows)[number]> = {};
  for (const c of creativeRows) creativeByKey[`${c.brand}:${c.adId}`] = c;

  const ads = Object.entries(byAd).map(([key, agg]) => {
    const creative = creativeByKey[key];
    const rawType = (creative?.objectType || "unknown").toLowerCase();
    const objectType = rawType.includes("video") ? "video" : rawType.includes("image") ? "image" : rawType === "unknown" ? "unknown" : "other";
    return {
      adId: agg.adId,
      adName: agg.adName,
      objectType,
      thumbnailUrl: creative?.thumbnailUrl || "",
      videoId: creative?.videoId || "",
      spend: agg.spend,
      impressions: agg.impressions,
      clicks: agg.clicks,
      ctr: agg.impressions > 0 ? (agg.clicks / agg.impressions) * 100 : 0,
      purchases: agg.purchases,
      cpp: agg.purchases > 0 ? agg.spend / agg.purchases : 0,
    };
  });

  type Bucket = { objectType: string; spend: number; purchases: number; impressions: number; clicks: number; adCount: number };
  const buckets: Record<string, Bucket> = {};
  for (const a of ads) {
    if (!buckets[a.objectType]) buckets[a.objectType] = { objectType: a.objectType, spend: 0, purchases: 0, impressions: 0, clicks: 0, adCount: 0 };
    const b = buckets[a.objectType];
    b.spend += a.spend;
    b.purchases += a.purchases;
    b.impressions += a.impressions;
    b.clicks += a.clicks;
    b.adCount++;
  }

  const summary = Object.values(buckets)
    .map((b) => ({
      objectType: b.objectType,
      spend: b.spend,
      purchases: b.purchases,
      ctr: b.impressions > 0 ? (b.clicks / b.impressions) * 100 : 0,
      cpp: b.purchases > 0 ? b.spend / b.purchases : 0,
      adCount: b.adCount,
    }))
    .sort((a, b) => b.spend - a.spend);

  const topAds = [...ads]
    .sort((a, b) => b.purchases - a.purchases || b.spend - a.spend)
    .slice(0, 12);

  return NextResponse.json({ summary, topAds });
}
