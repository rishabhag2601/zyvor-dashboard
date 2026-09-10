import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { isShipmozoConfigured } from "../../client";
import { listOutForDeliveryOrders } from "../../ofd";

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ ok: false, error: "not_configured" }, { status: 503 });
  }
  try {
    const force = req.nextUrl.searchParams.get("force") === "1";
    const dateFrom = req.nextUrl.searchParams.get("dateFrom") ?? undefined;
    const dateTo = req.nextUrl.searchParams.get("dateTo") ?? undefined;
    const result = await listOutForDeliveryOrders({ store: brand, force, dateFrom, dateTo });
    if (!result.ok) {
      return NextResponse.json({ ok: false, error: result.error ?? "ofd list failed", stage: result.stage }, { status: 502 });
    }
    return NextResponse.json({ ok: true, data: result.orders, total: result.total });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ ok: false, error: message, stage: "unknown" }, { status: 502 });
  }
}
