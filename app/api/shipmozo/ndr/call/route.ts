import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { setNdrCallOutcome } from "../../ndr";

const VALID_OUTCOMES = new Set(["CALL_CONFIRMED", "REFUSED_ON_CALL", "NOT_REACHABLE"]);

// Upserts the team's internal "did we call about this NDR" outcome —
// NdrCall table, never synced to Shopify/Shipmozo. Body: { orderId, outcome }.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  try {
    const body = await req.json().catch(() => ({}));
    const orderName = typeof body?.orderId === "string" ? body.orderId.trim() : "";
    const outcome = typeof body?.outcome === "string" ? body.outcome : "";
    if (!orderName) return NextResponse.json({ ok: false, error: "orderId required" }, { status: 400 });
    if (!VALID_OUTCOMES.has(outcome)) return NextResponse.json({ ok: false, error: "invalid outcome" }, { status: 400 });
    const result = await setNdrCallOutcome({ store: brand, orderName, outcome: outcome as "CALL_CONFIRMED" | "REFUSED_ON_CALL" | "NOT_REACHABLE" });
    return NextResponse.json({ ok: true, outcome, calledAt: result.calledAt });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
