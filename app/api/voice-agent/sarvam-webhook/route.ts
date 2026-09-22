import { NextRequest, NextResponse } from "next/server";
import { checkSarvamWebhookSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { findOrder } from "@/lib/voiceAgent/orders";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";
import { applyCallOutcome, type RawOutcome } from "@/lib/voiceAgent/callOutcome";
import { applyAiCallOutcome } from "@/lib/voiceAgent/aiCalling";
import { getDb } from "@/lib/db";
import { VOICE_AGENT_BRAND } from "@/lib/voiceAgent/orders";

// Result webhook for Sarvam's Instant Outbound API — POSTed once per call
// attempt, after it ends, to the URL we ourselves set in webhook_config.url
// when triggering the call (lib/voiceAgent/triggerCall.ts). Replaces the old
// on_end `push_call_outcome` tool (still live during the transition — see
// call-outcome/route.ts) with a source that's actually reliable: this fires
// regardless of whether the call even connected, so it's also where the
// escalation rule's "1st call was not_reachable" signal now comes from a
// real dialer/telephony status instead of the agent having to self-report
// it. Auth is a `?secret=` query param, not a header — Sarvam's webhook
// payload schema doesn't support custom headers (see checkSarvamWebhookSecret).
//
// Full payload schema: https://docs.sarvam.ai/api-reference/instant-outbound/webhook-payload
interface SarvamWebhookTranscriptTurn {
  role?: string;
  en_text?: string; // Sarvam's own English gloss/translation of this turn
  indic_text?: string; // the turn AS ACTUALLY SPOKEN (Hindi/other Indic language, or English if the call was in English) — this is what a human reviewing the call actually wants, not the English gloss
}

interface SarvamWebhookBody {
  attempt_id?: string;
  status?: string; // connected | no_answer | busy | failed
  interaction_id?: string | null;
  failure_reason?: string | null;
  final_agent_variables?: Record<string, unknown> | null;
  interaction_transcript?: SarvamWebhookTranscriptTurn[] | null;
  webhook_config?: { url?: string; metadata?: { order_id?: string; call_attempt?: number } | null };
}

// order_confirmation_status is an agent-prompt-defined variable, not a
// platform enum — these are the same 4 conversational values the old
// push_call_outcome tool used ("let the agent decide"), just sourced from
// Instant Outbound's result webhook instead of an in-call tool push. An
// unrecognized/missing value while status === "connected" defaults to
// "unclear" (flags for manual review) rather than guessing confirmed/
// cancelled — the mismatch is still surfaced via errorNote, never silent.
const ORDER_CONFIRMATION_MAP: Record<string, RawOutcome> = {
  confirmed: "confirmed",
  cancelled: "cancelled",
  canceled: "cancelled",
  unclear: "unclear",
  wrong_person: "wrong_person",
};

export async function POST(req: NextRequest) {
  if (!checkSarvamWebhookSecret(req)) return unauthorized();
  if (!checkRateLimit("sarvam-webhook", 60)) return rateLimited();

  const body = (await req.json().catch(() => ({}))) as SarvamWebhookBody;
  const status = typeof body.status === "string" ? body.status : "";
  const interactionId = typeof body.interaction_id === "string" ? body.interaction_id : null;
  const orderId = typeof body.webhook_config?.metadata?.order_id === "string" ? body.webhook_config.metadata.order_id : "";

  if (!orderId) {
    void logVoiceAgentEvent({
      endpoint: "sarvam-webhook", orderId: null, interactionId, requestJson: body,
      resultOk: false, errorNote: "webhook_config.metadata.order_id missing from payload",
    });
    return NextResponse.json({ ok: false, error: "webhook_config.metadata.order_id is required" }, { status: 400 });
  }

  const result = await findOrder(orderId, null);
  if (result.status !== "ok") {
    void logVoiceAgentEvent({
      endpoint: "sarvam-webhook", orderId, interactionId, requestJson: body, resultOk: false, errorNote: result.status,
    });
    return NextResponse.json({ ok: false, reason: "not_found" });
  }
  const { order, shipment } = result;

  let rawOutcome: RawOutcome;
  let mappingNote: string | null = null;
  if (status !== "connected") {
    // no_answer | busy | failed — the real dialer-level "couldn't reach them"
    // signal this app never had before (see CLAUDE.md's cancel-escalation
    // rule, which specifically needs a not_reachable 1st call to allow an
    // auto-cancel on a 2nd-call cancel).
    rawOutcome = "not_reachable";
  } else {
    const raw = typeof body.final_agent_variables?.order_confirmation_status === "string"
      ? (body.final_agent_variables.order_confirmation_status as string).trim().toLowerCase()
      : "";
    const mapped = ORDER_CONFIRMATION_MAP[raw];
    rawOutcome = mapped ?? "unclear";
    if (!mapped) {
      mappingNote = `unrecognized order_confirmation_status "${raw || "(missing)"}" on a connected call — defaulted to unclear`;
    }
  }

  // indic_text is the ORIGINAL-language line (Hindi/other, as actually
  // spoken — or English, if the call happened to be in English) — this is
  // what a human reviewing the call wants, not en_text (Sarvam's own English
  // gloss/translation of it, which was being stored here until 2026-09-22).
  // Falls back to en_text only on the rare turn missing indic_text.
  const transcript = Array.isArray(body.interaction_transcript) && body.interaction_transcript.length > 0
    ? body.interaction_transcript.map((t) => `${t.role ?? "?"}: ${t.indic_text || t.en_text || ""}`).join("\n")
    : null;

  // On a connected call, the agent's own call_summary (an agent-prompt-
  // defined variable, confirmed live 2026-09-15 alongside order_confirmation_
  // status) is a better summary than failure_reason, which is always null
  // when connected. On a no_answer/busy/failed call there's no conversation
  // to summarize, so failure_reason (Sarvam's own reason string) is the only
  // thing worth recording there.
  const summary = status === "connected"
    ? (typeof body.final_agent_variables?.call_summary === "string" ? (body.final_agent_variables.call_summary as string) : null)
    : (typeof body.failure_reason === "string" ? body.failure_reason : null);

  // Routing: this webhook belongs to the AI Calling module (a SEPARATE,
  // up-to-5-attempt system, see lib/voiceAgent/aiCalling.ts) if and only if
  // an AiCallOrder row exists for this order AND its lastAttemptId matches
  // THIS webhook's attempt_id — that's the one field that ties a specific
  // dial back to whichever system placed it. Any other call (manual/ad-hoc
  // test calls via triggerZyvorCall directly, or a stale/mismatched
  // attempt_id) falls through to the original OrderCall path unchanged, so
  // existing behavior for calls outside the AI Calling module never changes.
  const aiCallOrderDb = getDb(VOICE_AGENT_BRAND);
  const aiCallOrder = await aiCallOrderDb.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: order.name } } });
  const isAiCallingDial = !!aiCallOrder && !!body.attempt_id && aiCallOrder.lastAttemptId === body.attempt_id;

  if (isAiCallingDial) {
    const applied = await applyAiCallOutcome(order.name, shipment, rawOutcome, order.phone);

    void logVoiceAgentEvent({
      endpoint: "sarvam-webhook",
      orderId: order.name,
      outcome: rawOutcome,
      callNumber: applied.attempts,
      summary,
      transcript,
      interactionId,
      requestJson: body,
      resultOk: true,
      errorNote: applied.autoCancelError ?? mappingNote,
    });

    return NextResponse.json({
      ok: true,
      order_id: order.name,
      ai_calling: true,
      ai_call_outcome: applied.outcome,
      ai_call_attempts: applied.attempts,
      auto_cancelled: applied.autoCancelled,
      needs_manual_review: applied.needsManualReview,
      ...(applied.autoCancelError ? { auto_cancel_error: applied.autoCancelError } : {}),
    });
  }

  const applied = await applyCallOutcome(order, shipment, rawOutcome, "sarvam_instant_outbound");

  void logVoiceAgentEvent({
    endpoint: "sarvam-webhook",
    orderId: order.name,
    outcome: rawOutcome,
    callNumber: applied.slot,
    summary,
    transcript,
    interactionId,
    requestJson: body,
    resultOk: true,
    errorNote: applied.autoCancelError ?? mappingNote,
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
