import { NextRequest, NextResponse } from "next/server";
import { setAiCallManualOverride } from "@/lib/voiceAgent/aiCalling";
import { getZyvorSessionUser } from "@/lib/zyvorSession";

// Detail drawer's manual Confirm/Cancel override — staff directly sets a
// terminal AiCallOrder outcome without a real call behind it (e.g. they
// confirmed by phone/WhatsApp themselves, or want to give up on an order
// the AI Calling module hasn't resolved). Feeds the same unified
// confirmation logic as a real call outcome would (see
// lib/voiceAgent/aiCalling.ts's setAiCallManualOverride).
export async function POST(req: NextRequest, { params }: { params: Promise<{ orderName: string }> }) {
  const { orderName: encoded } = await params;
  const orderName = decodeURIComponent(encoded);
  const body = await req.json().catch(() => ({}));
  const outcome = body.outcome;
  if (outcome !== "confirmed" && outcome !== "cancelled") {
    return NextResponse.json({ ok: false, error: "outcome must be 'confirmed' or 'cancelled'" }, { status: 400 });
  }
  const user = await getZyvorSessionUser();
  await setAiCallManualOverride(orderName, outcome, user?.email ?? null);
  return NextResponse.json({ ok: true, orderName, outcome });
}
