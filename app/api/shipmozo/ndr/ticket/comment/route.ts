import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../../client";
import { sendTicketComment } from "../../../ndr";
import { recordDraftDecision } from "../../../ai-ticket-draft";

// Posts a new comment to an existing (real, live) reattempt ticket — a
// non-reversible action against Shipmozo's support system, not a local note.
// This is the ONLY place that ever calls sendTicketComment — the AI draft
// agent (ai-ticket-draft.ts) only ever writes a suggested draft, never sends
// it itself. Optional draftId ties this send back to an AiTicketDraft row so
// the outcome (approved-as-is vs edited) gets logged and, if applicable, fed
// into the approved-example library for future drafts.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const ticketId = typeof body?.ticketId === "string" ? body.ticketId.trim() : "";
    const comment = typeof body?.comment === "string" ? body.comment.trim() : "";
    const draftId = Number.isFinite(Number(body?.draftId)) ? Number(body.draftId) : null;
    if (!ticketId) return NextResponse.json({ ok: false, error: "ticketId required" }, { status: 400 });
    if (!comment) return NextResponse.json({ ok: false, error: "comment required" }, { status: 400 });
    const result = await sendTicketComment({ ticketId, comment });
    if (!result.ok) return NextResponse.json({ ok: false, error: result.message }, { status: 502 });
    if (draftId != null) {
      // Best-effort — the comment already sent successfully; don't fail the
      // user-visible request over a logging/learning-library write.
      await recordDraftDecision({ brand, draftId, finalText: comment }).catch((err) =>
        console.error("[ndr ticket comment] recordDraftDecision failed", err)
      );
    }
    return NextResponse.json({ ok: true, message: result.message });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
