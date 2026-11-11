import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { X_CAPI_BRAND, xConfig } from "@/lib/xAds/capi";

// Recent X Conversions API attempts for the Ads page (Zyvor only). Rows hold
// hashed identifiers only.
export async function GET() {
  const c = xConfig();
  const db = getDb(X_CAPI_BRAND);
  const [rows, counts] = await Promise.all([
    db.xConversion.findMany({ where: { brand: X_CAPI_BRAND }, orderBy: { createdAt: "desc" }, take: 100 }),
    db.xConversion.groupBy({ by: ["status"], where: { brand: X_CAPI_BRAND }, _count: true }),
  ]);
  return NextResponse.json({
    config: { dryRun: c.dryRun, sendOn: c.sendOn, pixelId: c.pixelId, configured: Boolean(c.consumerKey && c.accessToken && c.pixelId && c.eventId) },
    counts: Object.fromEntries(counts.map((r) => [r.status, r._count])),
    rows,
  });
}
