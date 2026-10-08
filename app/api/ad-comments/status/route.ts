import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { probeScopeStatus } from "@/lib/adComments/graph";

// The "are we live yet" endpoint the UI polls to decide whether to show the
// pending-approval banner or the real moderation queue. One cheap
// debug_token call (cached ~60s server-side) plus a few cheap counts.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const force = req.nextUrl.searchParams.get("force") === "true";

  const scope = await probeScopeStatus(force);

  const [total, needsAction, spam, negative, hiddenCount, autoReplied, byPlatform] = await Promise.all([
    db.adComment.count({ where: { brand } }),
    db.adComment.count({ where: { brand, status: "new" } }),
    db.adComment.count({ where: { brand, classification: "SPAM" } }),
    db.adComment.count({ where: { brand, classification: "NEGATIVE" } }),
    db.adComment.count({ where: { brand, isHidden: true } }),
    db.adComment.count({ where: { brand, repliedBy: "auto" } }),
    db.adComment.groupBy({ by: ["platform"], where: { brand }, _count: { _all: true } }),
  ]);
  const latest = await db.adComment.findFirst({ where: { brand }, orderBy: { syncedAt: "desc" }, select: { syncedAt: true } });

  return NextResponse.json({
    scope, // { ok, read, manage, error?, checkedAt } — read/manage are the two Meta permissions this whole feature is gated on
    canRead: scope.ok && (scope.read || scope.igRead),
    canModerate: scope.ok && ((scope.read && scope.manage) || (scope.igRead && scope.igManage)),
    platforms: {
      facebook: { canRead: scope.ok && scope.read, canModerate: scope.ok && scope.read && scope.manage },
      instagram: { canRead: scope.ok && scope.igRead, canModerate: scope.ok && scope.igRead && scope.igManage },
    },
    counts: {
      total,
      needsAction,
      spam,
      negative,
      hidden: hiddenCount,
      autoReplied,
      facebook: byPlatform.find((p) => p.platform === "facebook")?._count._all ?? 0,
      instagram: byPlatform.find((p) => p.platform === "instagram")?._count._all ?? 0,
    },
    lastSyncedAt: latest?.syncedAt ?? null,
  });
}
