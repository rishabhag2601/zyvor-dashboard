import { NextRequest, NextResponse } from "next/server";
import { mainDb } from "@/lib/db";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json();

  const data: { body?: string; done?: boolean; doneAt?: Date | null } = {};

  if (body.body !== undefined) {
    if (typeof body.body !== "string" || !body.body.trim()) {
      return NextResponse.json({ error: "body is required" }, { status: 400 });
    }
    data.body = body.body.trim();
  }

  if (body.done !== undefined) {
    data.done = Boolean(body.done);
    data.doneAt = data.done ? new Date() : null;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: "body or done is required" }, { status: 400 });
  }

  const note = await mainDb.workNote.update({
    where: { id: Number(id) },
    data,
  });
  return NextResponse.json(note);
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await mainDb.workNote.delete({ where: { id: Number(id) } });
  return NextResponse.json({ ok: true });
}
