import { getDb } from "@/lib/db";
import { VOICE_AGENT_BRAND } from "./orders";

interface LogArgs {
  endpoint: string;
  orderId?: string | null;
  phone?: string | null;
  outcome?: string | null;
  callNumber?: number | null;
  summary?: string | null;
  transcript?: string | null;
  interactionId?: string | null;
  requestJson: unknown;
  responseJson?: unknown; // raw response body actually returned to Sarvam — see schema comment
  resultOk: boolean;
  errorNote?: string | null;
}

// Fire-and-forget by design (callers `void` this) — a logging failure must
// never block or fail the actual tool response back to Sarvam mid-call.
export async function logVoiceAgentEvent(args: LogArgs): Promise<void> {
  try {
    const db = getDb(VOICE_AGENT_BRAND);
    await db.voiceAgentLog.create({
      data: {
        brand: VOICE_AGENT_BRAND,
        endpoint: args.endpoint,
        orderId: args.orderId ?? null,
        phone: args.phone ?? null,
        outcome: args.outcome ?? null,
        callNumber: args.callNumber ?? null,
        summary: args.summary ?? null,
        transcript: args.transcript ?? null,
        interactionId: args.interactionId ?? null,
        requestJson: JSON.stringify(args.requestJson ?? {}),
        responseJson: args.responseJson !== undefined ? JSON.stringify(args.responseJson) : null,
        resultOk: args.resultOk,
        errorNote: args.errorNote ?? null,
      },
    });
  } catch {
    // Never let audit-logging break the actual tool call.
  }
}
