import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { fetchCallRecordingUrl } from "@/lib/voiceAgent/recording";
import { CALL_RESULT_ENDPOINTS } from "@/lib/voiceAgent/callResultEndpoints";

// Backs the Shipping tab's clickable "🤖 AI Call: customer requested
// cancellation" comment (app/[store]/shipping/page.tsx's CommentCell) — that
// exact comment text is only ever written by lib/voiceAgent/aiCalling.ts's
// applyAiCallOutcome (confirmed unique via a repo-wide grep for the emoji),
// and it always embeds a "(call N)" that matches the VoiceAgentLog row's own
// callNumber field 1:1 (both come from the same `attempts + 1` value in the
// same request — see applyAiCallOutcome's cancelled branch). Gated under
// /api/shipmozo (same "shipping" RBAC module as the rest of this tab, see
// lib/zyvorAccess.ts) rather than /api/voice-agent, which is deliberately
// EXCLUDED from the session-auth gate entirely (middleware.ts) for Sarvam's
// own inbound tool calls — this route is for staff, not Sarvam, so it must
// stay behind the normal session gate.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ ok: false, error: "AI Calling / voice-agent call logs are Zyvor-only" }, { status: 400 });
  }

  const orderId = req.nextUrl.searchParams.get("orderId")?.trim();
  const callNumberRaw = req.nextUrl.searchParams.get("callNumber");
  const callNumber = callNumberRaw ? parseInt(callNumberRaw, 10) : NaN;
  const timestampRaw = req.nextUrl.searchParams.get("timestamp"); // ISO string parsed out of the comment text itself, for disambiguation
  // "cancelled" (the original use) or "confirmed" (AI-confirmed calls, added 2026-09-24).
  const outcome = req.nextUrl.searchParams.get("outcome") === "confirmed" ? "confirmed" : "cancelled";
  if (!orderId || !Number.isFinite(callNumber)) {
    return NextResponse.json({ ok: false, error: "orderId and callNumber are required" }, { status: 400 });
  }

  const db = getDb(brand);
  const candidates = await db.voiceAgentLog.findMany({
    where: { brand, orderId, endpoint: { in: [...CALL_RESULT_ENDPOINTS] }, outcome, callNumber },
    orderBy: { createdAt: "desc" },
  });
  if (candidates.length === 0) {
    return NextResponse.json({ ok: false, error: "No matching call log found for this order/call number" }, { status: 404 });
  }
  // Multiple rows can only happen if the (rare) legacy manual-calling system
  // ALSO logged a sarvam-webhook cancellation at the same call-number for
  // this order — pick whichever row's own createdAt is closest to the
  // timestamp embedded in the clicked comment line, since that timestamp was
  // written by the very same request that created the log row.
  const targetTime = timestampRaw ? Date.parse(timestampRaw) : NaN;
  const row = Number.isFinite(targetTime)
    ? candidates.reduce((best, c) => Math.abs(c.createdAt.getTime() - targetTime) < Math.abs(best.createdAt.getTime() - targetTime) ? c : best)
    : candidates[0];

  let audioUrl: string | null = null;
  let audioError: string | null = null;
  if (row.endpoint === "plivo-webhook") {
    // Our own Plivo agent: its recordings are kept by the agent service, not
    // in Sarvam's Analytics API, so there's nothing to fetch from here yet.
    audioError = "Recording playback isn't available here for calls made by the new voice agent — the transcript below is the full call.";
  } else if (row.interactionId) {
    const rec = await fetchCallRecordingUrl(row.interactionId, row.createdAt);
    audioUrl = rec.audioUrl;
    audioError = rec.error;
  } else {
    audioError = "No interaction_id logged for this call — the call may never have connected";
  }

  return NextResponse.json({
    ok: true,
    orderId: row.orderId,
    callNumber: row.callNumber,
    createdAt: row.createdAt,
    transcript: row.transcript,
    summary: row.summary,
    interactionId: row.interactionId,
    audioUrl,
    audioError,
  });
}
