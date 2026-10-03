import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { parseRaw } from "@/lib/supportEmail/parse";

// One attachment, parsed out of the stored raw message. ?inline=1 serves it
// for display (images in the mail body); otherwise as a download.
const INLINE_SAFE = /^(image\/(png|jpe?g|gif|webp)|application\/pdf)$/i;

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string; index: string }> }) {
  const brand = await getActiveBrand();
  const p = await params;
  const id = Number(p.id);
  const index = Number(p.index);
  const db = getDb(brand);
  const m = await db.supportEmail.findUnique({ where: { id }, select: { brand: true } });
  const raw = m?.brand === brand ? await db.supportEmailRaw.findUnique({ where: { emailId: id } }) : null;
  if (!raw) return NextResponse.json({ error: "not found" }, { status: 404 });
  const { mail } = await parseRaw(Buffer.from(raw.raw));
  const a = mail.attachments[index];
  if (!a) return NextResponse.json({ error: "attachment not found" }, { status: 404 });
  const filename = (a.filename ?? `attachment-${index + 1}`).replace(/["\r\n]/g, "_");
  const inline = req.nextUrl.searchParams.get("inline") === "1" && INLINE_SAFE.test(a.contentType);
  return new NextResponse(new Uint8Array(a.content), {
    headers: {
      "Content-Type": inline ? a.contentType : "application/octet-stream",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${filename}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
