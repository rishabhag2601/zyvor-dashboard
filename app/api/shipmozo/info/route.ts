import { NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, smOk, isShipmozoConfigured } from "../client";

// Health check — verifies the API + configured keys are operational.
export async function GET() {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  try {
    const resp = await smGet("/info", brand);
    return NextResponse.json({ ok: smOk(resp), message: resp.message, data: resp.data });
  } catch (e) {
    return NextResponse.json({ ok: false, error: String(e) }, { status: 502 });
  }
}
