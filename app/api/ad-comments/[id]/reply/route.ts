import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { getPageToken } from "@/lib/adComments/pageToken";
import { postCommentReply } from "@/lib/adComments/sync";
import { recordSocialReply } from "@/lib/adComments/learning";

// Manual reply — the Approve/Edit/Send action for GOOD comments. Honest on
// failure: a permission_pending/token_error result is returned as-is, never
// swallowed into a fake "sent".
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;
  const body = await req.json().catch(() => ({}));
  const message = typeof body.message === "string" ? body.message.trim() : "";
  // Instagram price/buy: the private DM (sent first); "" sends only the public reply.
  const dm = typeof body.dm === "string" ? body.dm.trim() : "";
  if (!message) return NextResponse.json({ error: "message required" }, { status: 400 });

  const db = getDb(brand);
  const comment = await db.adComment.findUnique({ where: { id } });
  if (!comment || comment.brand !== brand) return NextResponse.json({ error: "not found" }, { status: 404 });

  const user = await getZyvorSessionUser();
  const actor = user ? `user:${user.email}` : "user";

  // Claim first so a double click or an auto-reply in the same moment cannot
  // post twice. "replying" goes back to the previous status on failure.
  const claim = await db.adComment.updateMany({ where: { id, status: { notIn: ["replied", "replying", "deleted"] } }, data: { status: "replying" } });
  if (claim.count !== 1) return NextResponse.json({ ok: false, reason: "other", error: "already replied or being replied" }, { status: 409 });

  let result: Awaited<ReturnType<typeof postCommentReply>>;
  try {
    const pageToken = await getPageToken();
    result = await postCommentReply(brand, comment, message, dm, pageToken);
  } catch (e) {
    result = { ok: false, stage: "public", error: e instanceof Error ? e.message : "failed to mint page token" };
  }

  await db.adCommentLog.create({
    data: {
      brand,
      commentId: id,
      action: "reply",
      actor,
      before: JSON.stringify({ message: comment.message }),
      after: JSON.stringify(result.ok ? { reply: message, dm: result.dmSent ? dm : "" } : result),
      ok: result.ok,
      error: result.ok ? "" : result.error,
    },
  });

  if (!result.ok) {
    await db.adComment.update({ where: { id }, data: { status: comment.status } });
    return NextResponse.json({ ok: false, error: result.error });
  }

  await db.adComment.update({ where: { id }, data: { status: "replied", repliedBy: actor, replyText: message, moderatedAt: new Date() } });
  // The agent learns from every reply a person sends (draft vs what went out).
  // The reply is already posted, so a failure here is reported, not undone.
  try {
    await recordSocialReply(brand, { channel: "comment", refId: id, intent: comment.intent, language: comment.language, customerText: comment.message, aiDraft: comment.suggestedReply, finalReply: message, sentBy: actor });
  } catch (e) {
    return NextResponse.json({ ok: true, learnError: e instanceof Error ? e.message : "could not record the reply for learning" });
  }
  return NextResponse.json({ ok: true });
}
