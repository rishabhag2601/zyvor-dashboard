import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../../client";
import { generateTicketDraft, getLatestPendingDraft } from "../../../ai-ticket-draft";

// GET ?ticketId=&lastComment= — returns the latest un-actioned draft for this
// ticket if one still matches the thread's current latest Shimozo message
// (null if none, or if the thread has moved on since it was generated).
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  const ticketId = req.nextUrl.searchParams.get("ticketId");
  if (!ticketId) return NextResponse.json({ ok: false, error: "ticketId required" }, { status: 400 });
  const lastComment = req.nextUrl.searchParams.get("lastComment");
  try {
    const draft = await getLatestPendingDraft(brand, ticketId, lastComment);
    return NextResponse.json({ ok: true, draft });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}

// POST { ticketId, orderName } — generates (or regenerates) an AI draft
// reply. Never posts anything to Shimozo — this only writes an AiTicketDraft
// row for the user to review/edit/approve in TicketChatModal.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const ticketId = typeof body?.ticketId === "string" ? body.ticketId.trim() : "";
    const orderName = typeof body?.orderName === "string" ? body.orderName.trim() : "";
    if (!ticketId) return NextResponse.json({ ok: false, error: "ticketId required" }, { status: 400 });
    if (!orderName) return NextResponse.json({ ok: false, error: "orderName required" }, { status: 400 });
    const draft = await generateTicketDraft({ brand, ticketId, orderName });
    return NextResponse.json({ ok: true, draft });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
