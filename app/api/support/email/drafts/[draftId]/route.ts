import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// PUT saves the agent's edits; DELETE discards the draft (status rejected).
export async function PUT(req: NextRequest, { params }: { params: Promise<{ draftId: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).draftId);
  const body = await req.json().catch(() => ({}));
  const db = getDb(brand);
  const d = await db.supportEmailDraft.findUnique({ where: { id } });
  if (!d || d.brand !== brand) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (d.status !== "pending" && d.status !== "failed") return NextResponse.json({ error: `draft is ${d.status}` }, { status: 409 });
  await db.supportEmailDraft.update({
    where: { id },
    data: {
      subject: typeof body.subject === "string" ? body.subject : d.subject,
      body: typeof body.body === "string" ? body.body : d.body,
      toAddress: typeof body.toAddress === "string" ? body.toAddress.trim() : d.toAddress,
      ccJson: Array.isArray(body.cc) ? JSON.stringify(body.cc) : d.ccJson,
      // Keep the AI's text before the first edit, for learning.
      ...(d.createdBy === "ai" && !d.originalBody ? { originalBody: d.body } : {}),
    },
  });
  return NextResponse.json({ ok: true });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ draftId: string }> }) {
  const brand = await getActiveBrand();
  const id = Number((await params).draftId);
  const db = getDb(brand);
  const r = await db.supportEmailDraft.updateMany({ where: { id, brand, status: { in: ["pending", "failed"] } }, data: { status: "rejected" } });
  if (r.count !== 1) return NextResponse.json({ error: "draft not found or already handled" }, { status: 409 });
  return NextResponse.json({ ok: true });
}
