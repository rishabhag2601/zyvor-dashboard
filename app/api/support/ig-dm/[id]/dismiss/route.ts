import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// "No reply needed": leaves the queue until the customer writes again.
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;
  const db = getDb(brand);
  const conv = await db.igConversation.findUnique({ where: { id } });
  if (!conv || conv.brand !== brand) return NextResponse.json({ ok: false, error: "not found" }, { status: 404 });
  const user = await getZyvorSessionUser();
  await db.igConversation.update({ where: { id }, data: { status: "dismissed" } });
  await db.adCommentLog.create({ data: { brand, commentId: id, action: "dm-dismiss", actor: user ? `user:${user.email}` : "user", before: JSON.stringify({ status: conv.status }), after: JSON.stringify({ status: "dismissed" }), ok: true } });
  return NextResponse.json({ ok: true });
}
