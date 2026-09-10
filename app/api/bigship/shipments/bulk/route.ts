import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { bsGet, isBigshipConfigured } from "../../client";
import { getActiveBrand } from "@/lib/activeStore";

// POST /api/bigship/shipments/bulk
// body: { ids: ["bigshipId1", "bigshipId2", ...] }
// Fetches details for each ID from BigShip and upserts into DB.
export async function POST(req: NextRequest) {
  if (!await isBigshipConfigured()) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const ids: string[] = (body.ids ?? []).map((s: string) => s.trim()).filter(Boolean);
  if (ids.length === 0) return NextResponse.json({ error: "no ids provided" }, { status: 400 });

  const results: { bigshipOrderId: string; shopifyOrderName: string | null; awbNumber: string | null; courier: string | null; status: string; error?: string }[] = [];

  for (const id of ids) {
    try {
      const [detailData, trackData] = await Promise.all([
        bsGet("/api/outbound/order-shipment-details", { MasterCustomOrderId: id }),
        bsGet("/api/outbound/track-order", { CustomGlobalOrderId: id }),
      ]);

      const details = detailData.data?.getOrderDetails;
      const awbNumber = details?.AwbNumber ?? trackData.data?.tracking_number ?? null;
      const courier = trackData.data?.courier_name ?? null;
      const rawStatus = details?.status ?? trackData.data?.tag ?? null;
      const invoiceNumber = details?.InvoiceNumber ? `#${details.InvoiceNumber}` : null;
      const orderDate = details?.created_at ? new Date(details.created_at) : null;

      const status = normalizeStatus(rawStatus);

      await db.shipment.upsert({
        where: { bigshipOrderId: id },
        create: { brand, bigshipOrderId: id, shopifyOrderName: invoiceNumber, awbNumber, courier, status, orderDate, lastSynced: new Date() },
        update: { awbNumber: awbNumber ?? undefined, courier: courier ?? undefined, status, orderDate: orderDate ?? undefined, lastSynced: new Date() },
      });

      results.push({ bigshipOrderId: id, shopifyOrderName: invoiceNumber, awbNumber, courier, status });
    } catch (e) {
      results.push({ bigshipOrderId: id, shopifyOrderName: null, awbNumber: null, courier: null, status: "pending", error: String(e) });
    }
  }

  return NextResponse.json({ imported: results.filter(r => !r.error).length, failed: results.filter(r => r.error).length, results });
}

import { SHIPMENT_RTO_STATUSES, SHIPMENT_DELIVERED_STATUSES } from "@/lib/constants";

function normalizeStatus(raw: string | null | undefined): string {
  if (!raw) return "pending";
  const lower = raw.toLowerCase();
  if (SHIPMENT_DELIVERED_STATUSES.some((s: string) => lower.includes(s))) return "delivered";
  if (SHIPMENT_RTO_STATUSES.some((s: string) => lower.includes(s))) return "rto";
  if (lower.includes("transit") || lower.includes("in-transit")) return "in_transit";
  if (lower.includes("out for delivery") || lower.includes("out_for_delivery")) return "out_for_delivery";
  if (lower.includes("pickup scheduled") || lower.includes("pickup_scheduled")) return "pickup_scheduled";
  if (lower.includes("picked") || lower.includes("pickup") || lower.includes("rider assigned")) return "picked_up";
  if (lower.includes("cancel")) return "cancelled";
  return raw.toLowerCase().replace(/\s+/g, "_");
}
