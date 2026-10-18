import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// Mark an Action Pending item done (pickup / refund / replacement carried
// out), dismissed (not going ahead), or open again. Body {status, note}.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).id);
  const body = await req.json().catch(() => ({}));
  const status = body.status;
  if (status !== "done" && status !== "dismissed" && status !== "open") return NextResponse.json({ error: "status must be done, dismissed or open" }, { status: 400 });
  const note = typeof body.note === "string" ? body.note.trim().slice(0, 1000) : undefined;
  const user = await getZyvorSessionUser();
  const db = getDb(brand);
  const r = await db.supportCase.updateMany({
    where: { id, brand, actionStatus: { in: ["open", "done", "dismissed"] } },
    data: {
      actionStatus: status,
      ...(note !== undefined ? { actionNote: note } : {}),
      resolvedBy: status === "open" ? "" : user ? `user:${user.email}` : "user",
      resolvedAt: status === "open" ? null : new Date(),
    },
  });
  if (r.count !== 1) return NextResponse.json({ error: "action not found" }, { status: 404 });
  return NextResponse.json({ ok: true });
}
