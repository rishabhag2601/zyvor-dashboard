import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { fetchNdrTrackingBulk } from "../../ndr";

// Bulk live-tracking lookup for the NDR Comments column — POST { awbs: string[] }.
// Pooled + cached server-side in fetchNdrTrackingBulk; a bad/rate-limited AWB
// degrades to that AWB's own { ok: false } entry, never fails the whole batch.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const awbs = Array.isArray(body?.awbs) ? body.awbs.filter((a: unknown): a is string => typeof a === "string" && a.length > 0) : [];
    if (awbs.length === 0) return NextResponse.json({ ok: true, data: {} });
    const data = await fetchNdrTrackingBulk(brand, awbs);
    return NextResponse.json({ ok: true, data });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message }, { status: 502 });
  }
}
