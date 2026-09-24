import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { VOICE_AGENT_BRAND } from "@/lib/voiceAgent/aiCalling";
import { CALL_RESULT_ENDPOINTS } from "@/lib/voiceAgent/callResultEndpoints";

// Detail drawer's call history — every VoiceAgentLog row sarvam-webhook
// wrote for this order (both AI-Calling-queue dials and, if any exist,
// legacy/manual test calls — the log doesn't distinguish which system a row
// belongs to, only AiCallOrder.lastAttemptId does, so this is the order's
// FULL Sarvam call history, not just AI Calling attempts).
export async function GET(_req: Request, { params }: { params: Promise<{ orderName: string }> }) {
  const { orderName: encoded } = await params;
  const orderName = decodeURIComponent(encoded);
  const db = getDb(VOICE_AGENT_BRAND);
  const logs = await db.voiceAgentLog.findMany({
    where: { brand: VOICE_AGENT_BRAND, orderId: orderName, endpoint: { in: [...CALL_RESULT_ENDPOINTS, "call-outcome"] } },
    orderBy: { createdAt: "desc" },
  });
  const aiCallOrder = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  return NextResponse.json({
    ok: true,
    orderName,
    aiCallOrder,
    history: logs.map((l) => ({
      id: l.id,
      outcome: l.outcome,
      callNumber: l.callNumber,
      summary: l.summary,
      transcript: l.transcript,
      interactionId: l.interactionId,
      createdAt: l.createdAt,
      errorNote: l.errorNote,
    })),
  });
}
