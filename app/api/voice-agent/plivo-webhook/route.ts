import { NextRequest, NextResponse } from "next/server";
import { checkVoiceAgentWebhookSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { findOrder } from "@/lib/voiceAgent/orders";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";
import type { RawOutcome } from "@/lib/voiceAgent/callOutcome";
import { recordCallResult } from "@/lib/voiceAgent/callResult";
import { applyNdrCallResult, type NdrCallWebhookBody } from "@/lib/voiceAgent/ndrCalling";
import { transcriptForChecks, connectedButNotReached } from "@/lib/voiceAgent/checkTranscript";
import { flagOrderComment } from "@/lib/voiceAgent/aiCalling";

// Result webhook for our own Plivo + OpenAI Realtime voice agent
// (~/voice-agent, voice.zyvor.fashion) — the replacement for Sarvam, chosen
// per call by VOICE_AGENT_PROVIDER (lib/voiceAgent/triggerCall.ts). POSTed
// once per call:
//   - answered: when the call ends, with the outcome the agent passed to its
//     end_call tool (or "unclear" if it never called it)
//   - not answered: from Plivo's hangup callback, status busy/no_answer/failed
// Outcome handling is identical to sarvam-webhook (shared recordCallResult).
interface PlivoAgentWebhookBody {
  attempt_id?: string; // Plivo request_uuid, returned by /start and stored as the attempt id
  call_uuid?: string | null;
  status?: string; // connected | no_answer | busy | failed
  outcome?: string | null; // confirmed | cancelled | unclear | wrong_person (connected calls only)
  summary?: string | null;
  transcript?: { role?: string; text?: string }[] | null;
  note?: string | null;
  customer_audio_transcript?: string | null; // one-pass re-transcription of the customer's side
  details?: { customer_request?: string } | null; // COD: size / special request the agent noted
  metadata?: { kind?: string; order_id?: string; call_attempt?: number } | null;
}

const AGENT_OUTCOMES: Record<string, RawOutcome> = {
  confirmed: "confirmed",
  cancelled: "cancelled",
  unclear: "unclear",
  wrong_person: "wrong_person",
};

export async function POST(req: NextRequest) {
  if (!checkVoiceAgentWebhookSecret(req)) return unauthorized();
  if (!checkRateLimit("plivo-webhook", 60)) return rateLimited();

  const body = (await req.json().catch(() => ({}))) as PlivoAgentWebhookBody;

  // NDR re-delivery calls (NDR tab) report here too; they have their own
  // handling and never touch the COD-confirmation call state below.
  if (body.metadata?.kind === "ndr") {
    const r = await applyNdrCallResult(body as NdrCallWebhookBody);
    return NextResponse.json(r.json, { status: r.httpStatus });
  }
  const status = typeof body.status === "string" ? body.status : "";
  const callUuid = typeof body.call_uuid === "string" ? body.call_uuid : null;
  const orderId = typeof body.metadata?.order_id === "string" ? body.metadata.order_id : "";

  if (!orderId) {
    void logVoiceAgentEvent({
      endpoint: "plivo-webhook", orderId: null, interactionId: callUuid, requestJson: body,
      resultOk: false, errorNote: "metadata.order_id missing from payload",
    });
    return NextResponse.json({ ok: false, error: "metadata.order_id is required" }, { status: 400 });
  }

  const result = await findOrder(orderId, null);
  if (result.status !== "ok") {
    void logVoiceAgentEvent({
      endpoint: "plivo-webhook", orderId, interactionId: callUuid, requestJson: body, resultOk: false, errorNote: result.status,
    });
    return NextResponse.json({ ok: false, reason: "not_found" });
  }
  const { order, shipment } = result;

  let rawOutcome: RawOutcome;
  let mappingNote: string | null = typeof body.note === "string" ? body.note : null;
  if (status !== "connected") {
    rawOutcome = "not_reachable";
  } else {
    const raw = typeof body.outcome === "string" ? body.outcome.trim().toLowerCase() : "";
    const mapped = AGENT_OUTCOMES[raw];
    rawOutcome = mapped ?? "unclear";
    if (!mapped) {
      mappingNote = [mappingNote, `unrecognized outcome "${raw || "(missing)"}" on a connected call — defaulted to unclear`]
        .filter(Boolean).join("; ");
    }
  }

  const transcript = Array.isArray(body.transcript) && body.transcript.length > 0
    ? body.transcript.map((t) => `${t.role ?? "?"}: ${t.text ?? ""}`).join("\n")
    : null;
  const summary = typeof body.summary === "string" && body.summary ? body.summary : null;
  // Voicemail / no reply after the greeting: the line connected but no
  // person answered — that's "not reached", not "no decision".
  if (status === "connected" && rawOutcome === "unclear" && connectedButNotReached(transcript, body.customer_audio_transcript, body.note)) {
    rawOutcome = "not_reachable";
    mappingNote = [mappingNote, "no person answered (voicemail or no reply after the greeting) — recorded as not reached"].filter(Boolean).join("; ");
  }

  // Size or other request the agent noted on the call (2026-09-25, #3296: a
  // customer's size question was only caught by staff by hand). Written on
  // the order so staff see it before the parcel ships.
  const customerRequest = typeof body.details?.customer_request === "string" ? body.details.customer_request.trim() : "";
  if (status === "connected" && customerRequest) {
    await flagOrderComment(order.name, `🤖 Customer request (AI call, ${new Date().toISOString()}): ${customerRequest.slice(0, 300)}`).catch(() => {});
  }

  return recordCallResult({
    endpoint: "plivo-webhook",
    source: "plivo_voice_agent",
    order,
    shipment,
    attemptId: body.attempt_id ?? null,
    rawOutcome,
    summary,
    transcript,
    checkTranscript: transcriptForChecks(transcript, body.customer_audio_transcript),
    interactionId: callUuid,
    requestJson: body,
    mappingNote,
  });
}
