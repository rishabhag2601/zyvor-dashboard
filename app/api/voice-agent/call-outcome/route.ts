import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { findOrder, VOICE_AGENT_BRAND } from "@/lib/voiceAgent/orders";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";
import { cancelShipmentForBrand } from "@/app/api/shipmozo/shipment-cancel";

// Outcome webhook — Sarvam POSTs this once after every call ends. See
// docs/voice-agent-api.md.
//
// Five distinct outcomes are ACCEPTED and logged in full in VoiceAgentLog
// (raw, never collapsed) — the escalation rule below reads that raw value
// back for the "was the 1st call not_reachable" check, which the dashboard's
// own 3-value OrderCall.outcome field (ORDER_CONFIRMED | ORDER_CANCEL |
// NOT_REACHABLE — app/[store]/shipping/page.tsx's CALL_OUTCOMES) can't
// preserve on its own (unclear/wrong_person/not_reachable all bucket into
// NOT_REACHABLE there, same as staff's own manual calls always have). Field
// writes still use those 3 existing values — there's no independent "COD
// Confirmed" write path anywhere in this app (that field is derived from a
// Shopify tag GoKwik's own WhatsApp flow sets), so "confirmed via a call" IS
// exactly what ORDER_CONFIRMED already means.
const VALID_OUTCOMES = ["confirmed", "cancelled", "unclear", "wrong_person", "not_reachable"] as const;
type Outcome = (typeof VALID_OUTCOMES)[number];

const FIELD_VALUE: Record<Outcome, string> = {
  confirmed: "ORDER_CONFIRMED",
  cancelled: "ORDER_CANCEL",
  unclear: "NOT_REACHABLE",
  wrong_person: "NOT_REACHABLE",
  not_reachable: "NOT_REACHABLE",
};

export async function POST(req: NextRequest) {
  if (!checkSarvamSecret(req)) return unauthorized();
  if (!checkRateLimit("call-outcome", 120)) return rateLimited();

  const body = await req.json().catch(() => ({}));
  const orderId = typeof body.order_id === "string" ? body.order_id.trim() : "";
  const outcome = typeof body.outcome === "string" ? body.outcome.trim() : "";
  const summary = typeof body.summary === "string" ? body.summary.trim() : "";
  const transcript = typeof body.transcript === "string" ? body.transcript : null;

  if (!orderId) return NextResponse.json({ ok: false, error: "order_id is required" }, { status: 400 });
  if (!VALID_OUTCOMES.includes(outcome as Outcome)) {
    return NextResponse.json({ ok: false, error: `outcome must be one of: ${VALID_OUTCOMES.join(", ")}` }, { status: 400 });
  }
  if (!summary) return NextResponse.json({ ok: false, error: "summary is required" }, { status: 400 });

  const result = await findOrder(orderId, null);
  if (result.status !== "ok") {
    void logVoiceAgentEvent({
      endpoint: "call-outcome", orderId, outcome, summary, transcript, requestJson: body, resultOk: false, errorNote: result.status,
    });
    return NextResponse.json({ ok: false, reason: "not_found", message: "No order found with that order_id." });
  }

  const { order, shipment } = result;
  const db = getDb(VOICE_AGENT_BRAND);
  const typedOutcome = outcome as Outcome;
  const fieldValue = FIELD_VALUE[typedOutcome];

  // Which attempt is this? 1st Call unset -> attempt 1; 1st set + 2nd unset
  // -> attempt 2; both already set (shouldn't normally happen — the
  // dashboard only has 2 call slots) -> fall back to overwriting 2nd Call,
  // "latest call wins" same as the manual call-logging route, and never
  // auto-cancel from that fallback (safest default for an unmodeled case).
  const call1 = await db.orderCall.findUnique({
    where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: 1 } },
  });
  const call2 = await db.orderCall.findUnique({
    where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: 2 } },
  });
  const attempt: 1 | 2 | 3 = !call1 ? 1 : !call2 ? 2 : 3;
  const slot: 1 | 2 = attempt === 1 ? 1 : 2;

  await db.orderCall.upsert({
    where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: slot } },
    create: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: slot, outcome: fieldValue, calledBy: "sarvam_voice_agent" },
    update: { outcome: fieldValue, calledAt: new Date(), calledBy: "sarvam_voice_agent" },
  });

  // Cancel escalation — the specific rule (never a flat "cancelled = cancel"):
  //   attempt 1, cancelled            -> flag only, never auto-cancel.
  //   attempt 2, cancelled, AND the
  //     1st call's RAW outcome was
  //     literally "not_reachable"     -> auto-cancel for real.
  //   anything else that's cancelled  -> flag only.
  let autoCancelled = false;
  let autoCancelError: string | null = null;
  let needsManualReview = false;

  if (typedOutcome === "cancelled") {
    if (attempt === 2) {
      const call1Log = await db.voiceAgentLog.findFirst({
        where: { brand: VOICE_AGENT_BRAND, endpoint: "call-outcome", orderId: order.name, callNumber: 1 },
        orderBy: { createdAt: "desc" },
      });
      if (call1Log?.outcome === "not_reachable") {
        if (shipment) {
          const cancelResult = await cancelShipmentForBrand(VOICE_AGENT_BRAND, shipment.id, true);
          autoCancelled = cancelResult.body.ok === true;
          if (!autoCancelled) {
            autoCancelError = cancelResult.body.error ?? "Cancel failed";
            needsManualReview = true;
          }
        } else {
          autoCancelError = "No shipment record found to cancel";
          needsManualReview = true;
        }
      } else {
        needsManualReview = true; // 2nd-call cancel, but 1st call wasn't not_reachable
      }
    } else {
      needsManualReview = true; // attempt 1 (or unmodeled attempt 3+) cancel — never auto
    }

    if (needsManualReview) {
      const existing = await db.orderComment.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: order.name } } });
      const flagLine = `🎙️ Cancel requested via Sarvam voice agent (call ${slot}) — ${new Date().toISOString()}. Needs staff review/action.`;
      const newComment = existing?.comment ? `${flagLine}\n\n${existing.comment}` : flagLine;
      await db.orderComment.upsert({
        where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: order.name } },
        create: { brand: VOICE_AGENT_BRAND, orderName: order.name, comment: newComment, updatedBy: "sarvam_voice_agent" },
        update: { comment: newComment, updatedBy: "sarvam_voice_agent" },
      });
    }
  }

  void logVoiceAgentEvent({
    endpoint: "call-outcome", orderId: order.name, outcome, callNumber: slot, summary, transcript, requestJson: body,
    resultOk: true, errorNote: autoCancelError,
  });

  return NextResponse.json({
    ok: true,
    order_id: order.name,
    call_number_set: slot,
    outcome_recorded: fieldValue,
    auto_cancelled: autoCancelled,
    needs_manual_review: needsManualReview,
    ...(autoCancelError ? { auto_cancel_error: autoCancelError } : {}),
  });
}
