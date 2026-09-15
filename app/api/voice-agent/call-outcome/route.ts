import { NextRequest, NextResponse } from "next/server";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { findOrder } from "@/lib/voiceAgent/orders";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";
import { applyCallOutcome, VALID_RAW_OUTCOMES, type RawOutcome } from "@/lib/voiceAgent/callOutcome";

// Outcome webhook — the on_end `push_call_outcome` tool POSTs this once
// after a call ends. See docs/voice-agent-api.md. Being superseded by
// /api/voice-agent/sarvam-webhook (Instant Outbound's own result webhook,
// which additionally gives a real `not_reachable` signal from call status
// rather than relying on the agent to self-report it) — kept live during the
// transition since push_call_outcome's registration status on Sarvam's side
// is currently ambiguous (see CLAUDE.md). Both routes share the exact same
// escalation logic via lib/voiceAgent/callOutcome.ts.
export async function POST(req: NextRequest) {
  if (!checkSarvamSecret(req)) return unauthorized();
  if (!checkRateLimit("call-outcome", 120)) return rateLimited();

  const body = await req.json().catch(() => ({}));
  const orderId = typeof body.order_id === "string" ? body.order_id.trim() : "";
  const outcome = typeof body.outcome === "string" ? body.outcome.trim() : "";
  const summary = typeof body.summary === "string" ? body.summary.trim() : "";
  const transcript = typeof body.transcript === "string" ? body.transcript : null;

  if (!orderId) return NextResponse.json({ ok: false, error: "order_id is required" }, { status: 400 });
  if (!VALID_RAW_OUTCOMES.includes(outcome as RawOutcome)) {
    return NextResponse.json({ ok: false, error: `outcome must be one of: ${VALID_RAW_OUTCOMES.join(", ")}` }, { status: 400 });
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
  const typedOutcome = outcome as RawOutcome;

  const applied = await applyCallOutcome(order, shipment, typedOutcome, "sarvam_voice_agent");

  void logVoiceAgentEvent({
    endpoint: "call-outcome", orderId: order.name, outcome, callNumber: applied.slot, summary, transcript, requestJson: body,
    resultOk: true, errorNote: applied.autoCancelError,
  });

  return NextResponse.json({
    ok: true,
    order_id: order.name,
    call_number_set: applied.slot,
    outcome_recorded: applied.fieldValue,
    auto_cancelled: applied.autoCancelled,
    needs_manual_review: applied.needsManualReview,
    ...(applied.autoCancelError ? { auto_cancel_error: applied.autoCancelError } : {}),
  });
}
