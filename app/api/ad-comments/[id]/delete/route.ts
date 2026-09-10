import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { getPageToken } from "@/lib/adComments/pageToken";
import { deleteComment } from "@/lib/adComments/graph";

// Permanent delete — manual + confirm-gated ONLY. Never called from the
// sync/auto-mode path (see lib/adComments/sync.ts — there is no auto-delete
// code path at all, not even behind a flag). Requires body.confirm === true
// as a server-side belt-and-braces check, not just a client-side dialog.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;
  const body = await req.json().catch(() => ({}));
  if (body.confirm !== true) return NextResponse.json({ error: "confirm required" }, { status: 400 });

  const db = getDb(brand);
  const comment = await db.adComment.findUnique({ where: { id } });
  if (!comment || comment.brand !== brand) return NextResponse.json({ error: "not found" }, { status: 404 });

  const user = await getZyvorSessionUser();
  const actor = user ? `user:${user.email}` : "user";

  let result: Awaited<ReturnType<typeof deleteComment>>;
  try {
    const pageToken = await getPageToken();
    result = await deleteComment(id, pageToken);
  } catch (e) {
    result = { ok: false, reason: "token_error", error: e instanceof Error ? e.message : "failed to mint page token" };
  }

  await db.adCommentLog.create({
    data: {
      brand,
      commentId: id,
      action: "delete",
      actor,
      before: JSON.stringify({ message: comment.message, fromName: comment.fromName }),
      after: JSON.stringify(result.ok ? { deleted: true } : result),
      ok: result.ok,
      error: result.ok ? "" : result.error,
    },
  });

  if (!result.ok) return NextResponse.json({ ok: false, reason: result.reason, error: result.error });

  await db.adComment.update({ where: { id }, data: { status: "deleted", moderatedAt: new Date() } });
  return NextResponse.json({ ok: true });
}
