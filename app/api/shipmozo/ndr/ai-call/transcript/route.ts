import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// Transcripts of an order's AI re-delivery calls (NDR tab), newest first —
// from the VoiceAgentLog rows applyNdrCallResult writes per call
// (lib/voiceAgent/ndrCalling.ts). GET ?order=#1234. Zyvor-only.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") return NextResponse.json({ ok: false, error: "AI calling is Zyvor-only" }, { status: 400 });
  const order = (req.nextUrl.searchParams.get("order") ?? "").trim();
  if (!order) return NextResponse.json({ ok: false, error: "order required" }, { status: 400 });
  const rows = await getDb("zyvor").voiceAgentLog.findMany({
    where: { brand: "zyvor", endpoint: "ndr-call-webhook", orderId: order, resultOk: true },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: { createdAt: true, outcome: true, summary: true, transcript: true, errorNote: true, responseJson: true },
  });
  const calls = rows.map((r) => {
    let ticketAction: string | null = null;
    try {
      ticketAction = r.responseJson ? (JSON.parse(r.responseJson).ticketAction ?? null) : null;
    } catch { /* older/odd row — just omit */ }
    // Stored as "agent: ...\ncustomer: ..." (one turn per line).
    const turns = (r.transcript ?? "").split("\n").filter(Boolean).map((line) => {
      const i = line.indexOf(": ");
      return i > 0 ? { role: line.slice(0, i), text: line.slice(i + 2) } : { role: "?", text: line };
    });
    return { at: r.createdAt.toISOString(), outcome: r.outcome, summary: r.summary, note: r.errorNote, ticketAction, turns };
  });
  return NextResponse.json({ ok: true, calls });
}
