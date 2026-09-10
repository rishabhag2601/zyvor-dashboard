import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { sendCampaign } from "@/lib/whatsapp/campaign";

// Send a campaign now. Runs inline (throttled); returns final counts.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const { id } = await req.json();
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  try {
    const result = await sendCampaign(brand, Number(id));
    return NextResponse.json({ ok: true, ...result });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "send failed" }, { status: 400 });
  }
}
