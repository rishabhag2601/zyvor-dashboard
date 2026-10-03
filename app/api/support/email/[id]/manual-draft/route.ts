import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { replySubject } from "@/lib/supportEmail/reply";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// Empty draft for a reply written by hand (no AI call).
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).id);
  const db = getDb(brand);
  const m = await db.supportEmail.findUnique({ where: { id } });
  if (!m || m.brand !== brand || m.direction !== "in") return NextResponse.json({ error: "not found" }, { status: 404 });
  const user = await getZyvorSessionUser();
  const senderMails = await db.supportEmail.findMany({ where: { brand, direction: "in", fromAddress: m.fromAddress }, select: { id: true } });
  await db.supportEmailDraft.updateMany({ where: { brand, emailId: { in: senderMails.map((x) => x.id) }, status: "pending" }, data: { status: "superseded" } });
  const replyTo = (JSON.parse(m.replyToJson) as { address: string }[])[0]?.address || m.fromAddress;
  const d = await db.supportEmailDraft.create({
    data: { brand, emailId: m.id, toAddress: replyTo, subject: replySubject(m.subject), body: "", createdBy: user ? `user:${user.email}` : "user" },
  });
  return NextResponse.json({ ok: true, draftId: d.id });
}
