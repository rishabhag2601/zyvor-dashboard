import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { autoReplyBlocker } from "@/lib/adComments/sync";
import { getSocialAutoIntents } from "@/lib/adComments/learning";
import { getCatalog } from "@/lib/adComments/products";

// List AdComment rows for the current brand, filterable by classification /
// ad / hidden / needs-action. Also returns the distinct ad directory so the
// UI can render a filter dropdown + group comments by ad without a second
// round trip.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const sp = req.nextUrl.searchParams;

  const where: Record<string, unknown> = { brand };
  const classification = sp.get("classification");
  if (classification) where.classification = classification;
  const adId = sp.get("adId");
  if (adId) where.adId = adId;
  const hidden = sp.get("hidden");
  if (hidden === "true") where.isHidden = true;
  if (hidden === "false") where.isHidden = false;
  if (sp.get("needsAction") === "true") where.status = "new";
  const platform = sp.get("platform");
  if (platform) where.platform = platform;
  const source = sp.get("source");
  if (source) where.source = source;

  const limit = Math.min(Number(sp.get("limit")) || 200, 500);

  const [rows, adRows, autoIntents, catalog] = await Promise.all([
    db.adComment.findMany({ where, orderBy: { createdTime: "desc" }, take: limit }),
    db.adComment.findMany({ where: { brand }, select: { adId: true, adName: true, postId: true }, distinct: ["adId"] }),
    getSocialAutoIntents(brand),
    getCatalog(brand).catch(() => []),
  ]);

  return NextResponse.json({
    // autoBlocker: why auto-reply left this comment for a person (null = eligible).
    comments: rows.map((r) => ({ ...r, autoBlocker: r.classification === "GOOD" && r.status === "new" ? autoReplyBlocker(r, { autoIntents, prices: catalog.map((p) => p.price), links: catalog.map((p) => p.url) }) : null })),
    ads: adRows.filter((a) => a.adId),
  });
}
