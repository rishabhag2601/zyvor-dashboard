import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { translateToEnglish } from "@/lib/adComments/classify";

// English translation for staff, on demand. body.what = "comment" translates
// the comment itself; "reply" translates body.text (the draft as it stands in
// the reply box). Results for the stored comment / stored draft are saved so
// the next page load shows them without another call. Nothing goes to Meta.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;
  const body = await req.json().catch(() => ({}));
  const what = body?.what === "reply" ? "reply" : "comment";

  const db = getDb(brand);
  const comment = await db.adComment.findUnique({ where: { id } });
  if (!comment || comment.brand !== brand) return NextResponse.json({ error: "not found" }, { status: 404 });

  const text = what === "comment" ? comment.message : String(body?.text ?? "").trim();
  if (!text) return NextResponse.json({ error: "nothing to translate" }, { status: 400 });

  try {
    const t = await translateToEnglish(text);
    if (what === "comment") {
      await db.adComment.update({ where: { id }, data: { messageEn: t.english, ...(comment.language ? {} : { language: t.language }) } });
    } else if (text === comment.suggestedReply.trim()) {
      await db.adComment.update({ where: { id }, data: { suggestedReplyEn: t.english } });
    }
    return NextResponse.json({ ok: true, ...t });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : "translation failed" }, { status: 502 });
  }
}
