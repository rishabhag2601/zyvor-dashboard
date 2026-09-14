import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { findOrder, VOICE_AGENT_BRAND } from "@/lib/voiceAgent/orders";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";

// Tier 1, GUARDED write. Does NOT hard-cancel — flags the order for staff to
// action through the dashboard's existing cancel flow. Reuses that flow's own
// mechanism rather than inventing anything: sets 2nd Call = "Order Cancel",
// the exact same OrderCall row/value staff themselves set to mark an order
// cancel-pending in the Shipments tab (app/[store]/shipping/page.tsx's
// CALL_OUTCOMES) — from there a human clicks the dashboard's own real-cancel
// action (performShimozoCancel), which actually calls Shipmozo/Shopify. This
// endpoint never calls that. See docs/voice-agent-api.md.
const CANCELLABLE_STATUSES = new Set(["new_order", "pickup_scheduled"]);

export async function POST(req: NextRequest) {
  if (!checkSarvamSecret(req)) return unauthorized();
  if (!checkRateLimit("cancel-order", 30)) return rateLimited();

  const body = await req.json().catch(() => ({}));
  const orderId = typeof body.order_id === "string" ? body.order_id.trim() : "";
  const phone = typeof body.phone === "string" ? body.phone.trim() : "";

  if (!orderId || !phone) {
    return NextResponse.json({ ok: false, error: "order_id and phone are both required" }, { status: 400 });
  }

  const result = await findOrder(orderId, phone);
  if (result.status !== "ok") {
    void logVoiceAgentEvent({
      endpoint: "cancel-order", orderId, phone, requestJson: body, resultOk: false, errorNote: result.status,
    });
    return NextResponse.json({
      ok: false,
      reason: "not_found",
      message: "I couldn't find an order matching those details. Could you double-check the order number?",
    });
  }

  const { order, shipment } = result;
  const db = getDb(VOICE_AGENT_BRAND);
  const now = new Date();

  await db.orderCall.upsert({
    where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: 2 } },
    create: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: 2, outcome: "ORDER_CANCEL", calledBy: "sarvam_voice_agent" },
    update: { outcome: "ORDER_CANCEL", calledAt: now, calledBy: "sarvam_voice_agent" },
  });

  // Non-destructive: prepend to any existing staff note rather than
  // overwriting it (OrderComment is otherwise a single overwrite-on-save
  // slot, see app/api/shipmozo/shipments/comment/route.ts).
  const existing = await db.orderComment.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: order.name } } });
  const flagLine = `🎙️ Cancel requested via Sarvam voice agent — ${now.toISOString()}, phone verified. Needs staff review/action.`;
  const newComment = existing?.comment ? `${flagLine}\n\n${existing.comment}` : flagLine;
  await db.orderComment.upsert({
    where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: order.name } },
    create: { brand: VOICE_AGENT_BRAND, orderName: order.name, comment: newComment, updatedBy: "sarvam_voice_agent" },
    update: { comment: newComment, updatedBy: "sarvam_voice_agent" },
  });

  const cancellable = shipment ? CANCELLABLE_STATUSES.has(shipment.status) : true;

  void logVoiceAgentEvent({
    endpoint: "cancel-order", orderId: order.name, phone, requestJson: body, resultOk: true,
  });

  return NextResponse.json({
    ok: true,
    order_id: order.name,
    flagged: true,
    message: cancellable
      ? "I've flagged your cancellation request — our team will process it shortly."
      : "I've flagged your cancellation request, but this order may have already shipped, so our team will confirm whether it can still be cancelled.",
  });
}
