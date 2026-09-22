import { NextResponse } from "next/server";
import { triggerAiConfirmationCall } from "@/lib/voiceAgent/aiCalling";

// Manual per-row "Call" button AND the bulk "Call All" sequencer (client
// calls this endpoint once per order, one at a time, not in parallel — see
// the AI Calling page component). triggerAiConfirmationCall() itself checks
// the module's kill switch + eligibility (terminal outcome only — no
// attempt/daily cap, both removed 2026-09-22) before placing a real call, so
// this route is a thin wrapper — never place a call anywhere else in this module.
export async function POST(_req: Request, { params }: { params: Promise<{ orderName: string }> }) {
  const { orderName: encoded } = await params;
  const orderName = decodeURIComponent(encoded);
  const result = await triggerAiConfirmationCall(orderName);
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
