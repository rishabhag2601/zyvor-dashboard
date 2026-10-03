import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// The complete original message (.eml), exactly as the mail server has it.
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).id);
  const db = getDb(brand);
  const m = await db.supportEmail.findUnique({ where: { id }, select: { brand: true } });
  const raw = m?.brand === brand ? await db.supportEmailRaw.findUnique({ where: { emailId: id } }) : null;
  if (!raw) return NextResponse.json({ error: "not found" }, { status: 404 });
  return new NextResponse(Buffer.from(raw.raw), {
    headers: { "Content-Type": "message/rfc822", "Content-Disposition": `attachment; filename="mail-${id}.eml"` },
  });
}
