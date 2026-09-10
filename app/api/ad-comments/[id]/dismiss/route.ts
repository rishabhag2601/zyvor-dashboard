import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// Local-only "reviewed, no action needed" — no Graph call, the comment stays
// exactly as-is on Meta. Just removes it from the needs-action queue.
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = (await params).id;

  const db = getDb(brand);
  const comment = await db.adComment.findUnique({ where: { id } });
  if (!comment || comment.brand !== brand) return NextResponse.json({ error: "not found" }, { status: 404 });

  const user = await getZyvorSessionUser();
  const actor = user ? `user:${user.email}` : "user";

  await db.adComment.update({ where: { id }, data: { status: "dismissed", moderatedAt: new Date() } });
  await db.adCommentLog.create({
    data: { brand, commentId: id, action: "dismiss", actor, before: JSON.stringify({ status: comment.status }), after: JSON.stringify({ status: "dismissed" }), ok: true },
  });

  return NextResponse.json({ ok: true });
}
