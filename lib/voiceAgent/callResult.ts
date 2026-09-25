import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { VOICE_AGENT_BRAND } from "./orders";
import { logVoiceAgentEvent } from "./log";
import { applyCallOutcome, type RawOutcome } from "./callOutcome";
import { applyAiCallOutcome, flagOrderComment } from "./aiCalling";
import { transcriptConfirmsCancel } from "./cancelCheck";
import { transcriptConfirmsConfirm } from "./confirmCheck";
import type { CallResultEndpoint } from "./callResultEndpoints";

interface RecordCallResultArgs {
  endpoint: CallResultEndpoint;
  // Recorded on OrderCall.calledBy for calls outside the AI Calling module.
  source: string;
  order: { name: string; phone: string | null };
  shipment: { id: number; status: string } | null;
  attemptId: string | null;
  rawOutcome: RawOutcome;
  summary: string | null;
  transcript: string | null;
  // transcript + the one-pass customer re-transcription (checkTranscript.ts);
  // used only by the confirm/cancel checks. Falls back to transcript.
  checkTranscript?: string | null;
  interactionId: string | null;
  requestJson: unknown;
  mappingNote: string | null;
}

// Shared tail of the result webhooks (sarvam-webhook, plivo-webhook): once a
// provider's payload has been mapped to a raw outcome, decide which system
// placed the call and apply the outcome there.
//
// Routing: the call belongs to the AI Calling module (a SEPARATE system, see
// lib/voiceAgent/aiCalling.ts) if and only if an AiCallOrder row exists for
// this order AND its lastAttemptId matches this result's attempt id — that's
// the one field that ties a specific dial back to whichever system placed
// it. Any other call (manual/ad-hoc test calls via triggerZyvorCall
// directly, or a stale/mismatched attempt id) falls through to the original
// OrderCall path unchanged.
export async function recordCallResult(a: RecordCallResultArgs): Promise<NextResponse> {
  // A "cancelled" outcome can fire a real, irreversible cancel (AI Calling
  // directly; the legacy OrderCall path on a qualifying 2nd call). Only let
  // it through if a separate transcript check agrees the customer clearly
  // asked — otherwise record "unclear" (order stays in the queue) and flag
  // it for staff. See lib/voiceAgent/cancelCheck.ts for the #3441 incident.
  if (a.rawOutcome === "cancelled") {
    const check = await transcriptConfirmsCancel(a.checkTranscript ?? a.transcript);
    if (!check.confirmed) {
      a = { ...a, rawOutcome: "unclear", mappingNote: [a.mappingNote, `agent reported "cancelled" but ${check.note} — recorded as unclear, NOT cancelled`].filter(Boolean).join("; ") };
      await flagOrderComment(a.order.name, `🤖 AI Call said "cancel" but the transcript doesn't show a clear cancel request — NOT cancelled, please review (${new Date().toISOString()}).`).catch(() => {});
    }
  }
  // Same for "confirmed": a wrong confirm ships an unwanted COD parcel, so it
  // needs a clear yes in the transcript too (#3454 — see confirmCheck.ts).
  // No clear yes => "unclear": the order stays in the queue and is called again.
  if (a.rawOutcome === "confirmed") {
    const check = await transcriptConfirmsConfirm(a.checkTranscript ?? a.transcript);
    if (!check.confirmed) {
      a = { ...a, rawOutcome: "unclear", mappingNote: [a.mappingNote, `agent reported "confirmed" but ${check.note} — recorded as unclear, NOT confirmed`].filter(Boolean).join("; ") };
    }
  }
  const db = getDb(VOICE_AGENT_BRAND);
  const aiCallOrder = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName: a.order.name } } });
  const isAiCallingDial = !!aiCallOrder && !!a.attemptId && aiCallOrder.lastAttemptId === a.attemptId;

  if (isAiCallingDial) {
    const applied = await applyAiCallOutcome(a.order.name, a.shipment, a.rawOutcome, a.order.phone);

    void logVoiceAgentEvent({
      endpoint: a.endpoint,
      orderId: a.order.name,
      outcome: a.rawOutcome,
      callNumber: applied.attempts,
      summary: a.summary,
      transcript: a.transcript,
      interactionId: a.interactionId,
      requestJson: a.requestJson,
      resultOk: true,
      errorNote: applied.autoCancelError ?? a.mappingNote,
    });

    return NextResponse.json({
      ok: true,
      order_id: a.order.name,
      ai_calling: true,
      ai_call_outcome: applied.outcome,
      ai_call_attempts: applied.attempts,
      auto_cancelled: applied.autoCancelled,
      needs_manual_review: applied.needsManualReview,
      ...(applied.autoCancelError ? { auto_cancel_error: applied.autoCancelError } : {}),
    });
  }

  const applied = await applyCallOutcome(a.order, a.shipment, a.rawOutcome, a.source);

  void logVoiceAgentEvent({
    endpoint: a.endpoint,
    orderId: a.order.name,
    outcome: a.rawOutcome,
    callNumber: applied.slot,
    summary: a.summary,
    transcript: a.transcript,
    interactionId: a.interactionId,
    requestJson: a.requestJson,
    resultOk: true,
    errorNote: applied.autoCancelError ?? a.mappingNote,
  });

  return NextResponse.json({
    ok: true,
    order_id: a.order.name,
    call_number_set: applied.slot,
    outcome_recorded: applied.fieldValue,
    auto_cancelled: applied.autoCancelled,
    needs_manual_review: applied.needsManualReview,
    ...(applied.autoCancelError ? { auto_cancel_error: applied.autoCancelError } : {}),
  });
}
