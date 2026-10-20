import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { triggerNdrCall } from "@/lib/voiceAgent/ndrCalling";

// NDR tab's AI re-delivery calls (see lib/voiceAgent/ndrCalling.ts).
// POST {orderName, bulk?}  -> places one call (bulk=true = Call All, which
//                             skips courier-confirmed refusals)
// GET  ?orders=#1,#2       -> current NdrAiCall state for those orders, for
//                             polling while a call is in progress
// Zyvor-only: the voice agent only knows Zyvor orders.

export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") return NextResponse.json({ ok: false, error: "AI calling is Zyvor-only" }, { status: 400 });
  const body = await req.json().catch(() => ({}));
  const orderName = typeof body?.orderName === "string" ? body.orderName.trim() : "";
  if (!orderName) return NextResponse.json({ ok: false, error: "orderName required" }, { status: 400 });
  const result = await triggerNdrCall(orderName, { skipCourierRefused: body?.bulk === true });
  const status = result.ok ? 200 : result.reason === "agent_busy" ? 429 : result.reason === "agent_unavailable" || result.reason === "db_unavailable" ? 503 : result.reason === "agent_error" || result.reason === "not_configured" ? 502 : 409;
  return NextResponse.json(result, { status });
}

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") return NextResponse.json({ ok: false, error: "AI calling is Zyvor-only" }, { status: 400 });
  const orders = (req.nextUrl.searchParams.get("orders") ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 200);
  if (orders.length === 0) return NextResponse.json({ ok: true, calls: [] });
  const rows = await getDb("zyvor").ndrAiCall.findMany({ where: { brand: "zyvor", orderName: { in: orders } } });
  return NextResponse.json({ ok: true, calls: rows });
}
