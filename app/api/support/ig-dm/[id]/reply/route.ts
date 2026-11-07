import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";
import { getPageToken } from "@/lib/adComments/pageToken";
import { recordSocialReply } from "@/lib/adComments/learning";
import { sendDm } from "@/lib/igDm/graph";
import { insideWindow, threadOf } from "@/lib/igDm/sync";

// Approve & Send for a DM. Honest on failure: Meta's error comes back as-is.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;
  const body = await req.json().catch(() => ({}));
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return NextResponse.json({ ok: false, error: "message required" }, { status: 400 });

  const db = getDb(brand);
  const conv = await db.igConversation.findUnique({ where: { id } });
  if (!conv || conv.brand !== brand) return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });
  if (!insideWindow(conv.lastInboundAt)) {
    return NextResponse.json({ ok: false, error: "Instagram only allows replies within 24 hours of the customer's last message. Reply from the Instagram app." }, { status: 409 });
  }
  const user = await getZyvorSessionUser();
  const actor = user ? `user:${user.email}` : "user";

  const prevStatus = conv.status;
  const claim = await db.igConversation.updateMany({ where: { id, status: { not: "sending" } }, data: { status: "sending" } });
  if (claim.count !== 1) return NextResponse.json({ ok: false, error: "a reply is already being sent" }, { status: 409 });

  let r: Awaited<ReturnType<typeof sendDm>>;
  try {
    r = await sendDm(await getPageToken(), conv.igsid, message);
  } catch (e) {
    r = { ok: false, error: e instanceof Error ? e.message : "failed to mint page token" };
  }
  await db.adCommentLog.create({
    data: { brand, commentId: id, action: "dm-reply", actor, before: JSON.stringify({ draft: conv.draft }), after: JSON.stringify(r.ok ? { reply: message } : r), ok: r.ok, error: r.ok ? "" : r.error },
  });
  if (!r.ok) {
    await db.igConversation.update({ where: { id }, data: { status: prevStatus } });
    return NextResponse.json({ ok: false, error: r.error });
  }
  await db.igConversation.update({ where: { id }, data: { status: "replied", repliedBy: actor } });
  if (r.data.messageId) {
    await db.igMessage.upsert({ where: { id: r.data.messageId }, update: {}, create: { id: r.data.messageId, brand, conversationId: id, fromMe: true, text: message, createdTime: new Date() } });
  }
  // The agent learns from every reply a person sends. Already sent, so a
  // failure here is reported, not undone.
  try {
    const thread = await threadOf(brand, id);
    await recordSocialReply(brand, {
      channel: "dm", refId: conv.lastInboundId || `${id}:${Date.now()}`, intent: conv.intent, language: conv.language,
      customerText: thread.filter((m) => !m.fromMe).slice(-4).map((m) => m.text).join("\n"),
      aiDraft: conv.draftForId === conv.lastInboundId ? conv.draft : "", finalReply: message, sentBy: actor,
    });
  } catch (e) {
    return NextResponse.json({ ok: true, learnError: e instanceof Error ? e.message : "could not record the reply for learning" });
  }
  return NextResponse.json({ ok: true });
}
