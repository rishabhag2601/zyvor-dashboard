import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { translateToEnglish } from "@/lib/adComments/classify";

// English for staff. body.messageId translates (and saves) one message;
// body.text translates the draft as it stands in the reply box. Nothing is sent.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;
  const body = await req.json().catch(() => ({}));
  const db = getDb(brand);
  const conv = await db.igConversation.findUnique({ where: { id } });
  if (!conv || conv.brand !== brand) return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });
  let text = typeof body.text === "string" ? body.text.trim() : "";
  const msg = typeof body.messageId === "string" ? await db.igMessage.findUnique({ where: { id: body.messageId } }) : null;
  if (msg && msg.conversationId === id) text = msg.text;
  if (!text) return NextResponse.json({ ok: false, error: "nothing to translate" }, { status: 400 });
  try {
    const t = await translateToEnglish(text);
    if (msg) await db.igMessage.update({ where: { id: msg.id }, data: { textEn: t.english } });
    else if (text === conv.draft.trim()) await db.igConversation.update({ where: { id }, data: { draftEn: t.english } });
    return NextResponse.json({ ok: true, ...t });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "translation failed" }, { status: 502 });
  }
}
