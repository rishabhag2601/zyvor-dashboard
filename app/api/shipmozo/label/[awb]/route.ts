import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, smOk, isShipmozoConfigured, V1_PRIORITY } from "../../client";

// Get the shipping label (base64 PNG) for an AWB number. The image itself isn't
// stored (re-fetchable from Shipmozo anytime, not worth bloating the DB file) —
// we just record that a label was generated.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ awb: string }> }
) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { awb } = await params;
  const resp = await smGet<{ label: string; created_at: string }[]>(`/get-order-label/${encodeURIComponent(awb)}`, brand, V1_PRIORITY.HIGH);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "get-order-label failed" }, { status: 400 });
  }
  const entry = Array.isArray(resp.data) ? resp.data[0] : resp.data;
  if (entry?.label) {
    await db.shipment.updateMany({ where: { awbNumber: awb }, data: { labelGeneratedAt: new Date() } });
  }
  return NextResponse.json({ ok: true, label: entry?.label ?? null, createdAt: entry?.created_at ?? null });
}
