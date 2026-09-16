import { NextResponse } from "next/server";
import { getAiCallableOrders } from "@/lib/voiceAgent/aiCalling";

// The AI Calling module's main table — see getAiCallableOrders()'s own
// comment for the exact NOT-confirmed/NOT-cancelled/attempts<5 filter.
export async function GET() {
  const orders = await getAiCallableOrders();
  return NextResponse.json({ ok: true, orders });
}
