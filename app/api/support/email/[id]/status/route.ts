import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// Dismiss (no reply needed) or reopen a customer's open mails. Applies to
// this mail and every earlier one from the same sender. Only changes our
// own records, never the mailbox.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).id);
  const body = await req.json().catch(() => ({}));
  const status = body.status;
  if (status !== "dismissed" && status !== "new") return NextResponse.json({ error: "status must be dismissed or new" }, { status: 400 });
  const db = getDb(brand);
  const m = await db.supportEmail.findUnique({ where: { id } });
  if (!m || m.brand !== brand || m.direction !== "in") return NextResponse.json({ error: "not found" }, { status: 404 });

  if (status === "dismissed") {
    const r = await db.supportEmail.updateMany({
      where: { brand, direction: "in", fromAddress: m.fromAddress, status: "new", date: { lte: m.date } },
      data: { status: "dismissed" },
    });
    const ids = (await db.supportEmail.findMany({ where: { brand, direction: "in", fromAddress: m.fromAddress }, select: { id: true } })).map((x) => x.id);
    await db.supportEmailDraft.updateMany({ where: { brand, emailId: { in: ids }, status: "pending" }, data: { status: "rejected" } });
    return NextResponse.json({ ok: true, changed: r.count });
  }
  // Reopen: the newest mail goes back to "new"; a junk category is cleared
  // to CUSTOMER since a person just said it needs handling.
  await db.supportEmail.update({
    where: { id },
    data: { status: "new", ...(m.category !== "CUSTOMER" ? { category: "CUSTOMER", categoryReason: "reopened by staff" } : {}) },
  });
  return NextResponse.json({ ok: true, changed: 1 });
}
