import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { getPageToken } from "@/lib/adComments/pageToken";
import { setCommentHidden, type Platform } from "@/lib/adComments/graph";

// Hide (reversible) / unhide, driven by body.hidden. This is the *primary*
// destructive action for SPAM/NEGATIVE — delete is a separate, confirm-gated
// route, never reachable from here.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;
  const body = await req.json().catch(() => ({}));
  const hidden = body.hidden !== false; // default true (hide); explicit false = unhide

  const db = getDb(brand);
  const comment = await db.adComment.findUnique({ where: { id } });
  if (!comment || comment.brand !== brand) return NextResponse.json({ error: "not found" }, { status: 404 });

  const user = await getZyvorSessionUser();
  const actor = user ? `user:${user.email}` : "user";

  let result: Awaited<ReturnType<typeof setCommentHidden>>;
  try {
    const pageToken = await getPageToken();
    result = await setCommentHidden(comment.platform as Platform, id, hidden, pageToken);
  } catch (e) {
    result = { ok: false, reason: "token_error", error: e instanceof Error ? e.message : "failed to mint page token" };
  }

  await db.adCommentLog.create({
    data: {
      brand,
      commentId: id,
      action: hidden ? "hide" : "unhide",
      actor,
      before: JSON.stringify({ isHidden: comment.isHidden }),
      after: JSON.stringify(result.ok ? { isHidden: hidden } : result),
      ok: result.ok,
      error: result.ok ? "" : result.error,
    },
  });

  if (!result.ok) return NextResponse.json({ ok: false, reason: result.reason, error: result.error });

  await db.adComment.update({
    where: { id },
    data: { isHidden: hidden, status: hidden ? "hidden" : "new", moderatedAt: new Date() },
  });
  return NextResponse.json({ ok: true });
}
