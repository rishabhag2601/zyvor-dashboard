import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { checkSarvamSecret, unauthorized, checkRateLimit, rateLimited } from "@/lib/voiceAgent/security";
import { findOrder, VOICE_AGENT_BRAND } from "@/lib/voiceAgent/orders";
import { logVoiceAgentEvent } from "@/lib/voiceAgent/log";

// Outcome webhook — Sarvam POSTs this once after every call ends. See
// docs/voice-agent-api.md.
//
// The dashboard's call-confirmation system (OrderCall, app/[store]/shipping's
// CALL_OUTCOMES) only has 3 values: ORDER_CONFIRMED | ORDER_CANCEL |
// NOT_REACHABLE — there's no independent "COD Confirmed" write path in this
// app (that field is derived from a Shopify tag GoKwik's WhatsApp flow sets;
// nothing here ever writes it — see app/api/shipmozo/shipments/route.ts's
// codStatusFromTags). So "confirmed via a call" IS exactly what
// ORDER_CONFIRMED on 1st/2nd Call already means — this endpoint slots into
// that same field, matching how a staff member's own confirmation call is
// recorded. Sarvam's 4-way outcome collapses onto those 3 values (mapping
// below); the ORIGINAL value, plus summary/transcript, is preserved in full
// in VoiceAgentLog regardless of the collapse.
const OUTCOME_MAP: Record<string, string> = {
  confirmed: "ORDER_CONFIRMED",
  cancelled: "ORDER_CANCEL",
  unclear: "NOT_REACHABLE",
  wrong_person: "NOT_REACHABLE",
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
  if (!OUTCOME_MAP[outcome]) {
    return NextResponse.json({ ok: false, error: `outcome must be one of: ${Object.keys(OUTCOME_MAP).join(", ")}` }, { status: 400 });
  }
  if (!summary) return NextResponse.json({ ok: false, error: "summary is required" }, { status: 400 });

  const result = await findOrder(orderId, null);
  if (result.status !== "ok") {
    void logVoiceAgentEvent({
      endpoint: "call-outcome", orderId, outcome, summary, transcript, requestJson: body, resultOk: false, errorNote: result.status,
    });
    return NextResponse.json({ ok: false, reason: "not_found", message: "No order found with that order_id." });
  }

  const { order } = result;
  const db = getDb(VOICE_AGENT_BRAND);
  const mapped = OUTCOME_MAP[outcome];

  const call1 = await db.orderCall.findUnique({
    where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber: 1 } },
  });
  // Fill 1st Call if it's still blank; otherwise this is a follow-up call —
  // write/overwrite 2nd Call, same "latest call wins" semantics the manual
  // upsert already has (app/api/shipmozo/shipments/call/route.ts).
  const callNumber: 1 | 2 = call1 ? 2 : 1;

  await db.orderCall.upsert({
    where: { brand_orderName_callNumber: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber } },
    create: { brand: VOICE_AGENT_BRAND, orderName: order.name, callNumber, outcome: mapped, calledBy: "sarvam_voice_agent" },
    update: { outcome: mapped, calledAt: new Date(), calledBy: "sarvam_voice_agent" },
  });

  void logVoiceAgentEvent({
    endpoint: "call-outcome", orderId: order.name, outcome, summary, transcript, requestJson: body, resultOk: true,
  });

  return NextResponse.json({
    ok: true,
    order_id: order.name,
    call_number_set: callNumber,
    outcome_recorded: mapped,
  });
}
