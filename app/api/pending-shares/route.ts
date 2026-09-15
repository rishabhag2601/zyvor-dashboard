import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// Staff-facing to-do queue for the voice-agent's send-product-link tool —
// see prisma/schema.prisma's VoiceAgentPendingShare and
// app/api/voice-agent/send-product-link/route.ts. Normal dashboard
// session-gated route (module: whatsapp, lib/zyvorAccess.ts), NOT the
// SARVAM_TOOL_SECRET surface.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const status = req.nextUrl.searchParams.get("status"); // "pending" | "done" | omitted = all

  const rows = await db.voiceAgentPendingShare.findMany({
    where: { brand, ...(status ? { status } : {}) },
    orderBy: { createdAt: "desc" },
    take: 200,
  });
  return NextResponse.json({ shares: rows });
}

// Mark one queued share done — the staff member has sent the link
// themselves via WhatsApp. Body: { id }.
export async function PATCH(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json().catch(() => ({}));
  const id = Number(body?.id);
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });

  const existing = await db.voiceAgentPendingShare.findUnique({ where: { id } });
  if (!existing || existing.brand !== brand) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const user = await getZyvorSessionUser();
  const updated = await db.voiceAgentPendingShare.update({
    where: { id },
    data: { status: "done", doneAt: new Date(), doneBy: user?.email ?? null },
  });
  return NextResponse.json({ share: updated });
}
