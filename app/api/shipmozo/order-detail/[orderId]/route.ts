import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, smOk, isShipmozoConfigured } from "../../client";
import { normalizeStatus } from "../../status";

interface SmOrderDetail {
  order_status?: string;
  payment_type?: string;
  total_shipping_charges?: string | number;
  collectable_amount?: string | number; // amount to collect from customer — 0 for prepaid, order total for COD
  shipping_details?: { awb_number?: string; courier_company?: string; lr_number?: string | null };
}

async function fetchAndPersist(orderId: string, brand: Awaited<ReturnType<typeof getActiveBrand>>) {
  const db = getDb(brand);
  const resp = await smGet<SmOrderDetail>(`/get-order-detail/${encodeURIComponent(orderId)}`, brand);
  if (!smOk(resp)) {
    return { ok: false as const, error: resp.message ?? "get-order-detail failed" };
  }
  const detail = resp.data;
  if (detail) {
    await db.shipment.updateMany({
      where: { orderId },
      data: {
        status: detail.order_status ? normalizeStatus(detail.order_status) : undefined,
        paymentType: detail.payment_type?.toUpperCase() ?? undefined,
        shippingCost: detail.total_shipping_charges != null ? Number(detail.total_shipping_charges) : undefined,
        codAmount: detail.collectable_amount != null ? Number(detail.collectable_amount) : undefined,
        awbNumber: detail.shipping_details?.awb_number ?? undefined,
        courier: detail.shipping_details?.courier_company ?? undefined,
        lrNumber: detail.shipping_details?.lr_number ?? undefined,
        lastSynced: new Date(),
      },
    });
  }
  return { ok: true as const, data: detail };
}

const AWB_RETRY_DELAY_MS = 2500;

// Get full detail for a single order by order_id. Also refreshes the matching
// Shipment row (same fields sync-zyvor.mjs's importNewShipments writes on bulk import).
//
// ?retryAwb=1 — used right after booking (assign-courier/schedule-pickup),
// where the AWB can generate a moment after Shimozo confirms the courier.
// Fetches once; if the AWB still isn't back yet, waits and fetches once more
// (never more than 2 calls total) instead of forcing a full 1000-order sync
// just to pick up one order's AWB.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ orderId: string }> }
) {
  const brand = await getActiveBrand();
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { orderId } = await params;
  const retryAwb = req.nextUrl.searchParams.get("retryAwb") === "1";

  let result = await fetchAndPersist(orderId, brand);
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  if (retryAwb && !result.data?.shipping_details?.awb_number) {
    await new Promise((resolve) => setTimeout(resolve, AWB_RETRY_DELAY_MS));
    const retried = await fetchAndPersist(orderId, brand);
    if (retried.ok) result = retried;
  }
  return NextResponse.json({ ok: true, data: result.data });
}
