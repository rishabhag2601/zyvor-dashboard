import { NextResponse } from "next/server";
// Bigship is a towish/shukham-only carrier (Zyvor uses Shipmozo exclusively) — mainDb.
import { mainDb as db } from "@/lib/db";
import { bsGet, isBigshipConfigured } from "../../client";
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

export async function POST() {
  if (!await isBigshipConfigured()) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  const shipments = await db.shipment.findMany();
  const results: { id: number; bigshipOrderId: string; status: string; shippingCost?: number; error?: string }[] = [];

  for (const shipment of shipments) {
    try {
      // Fetch order details (status, AWB) and tracking (shipping cost) in parallel
      const [detailData, trackData] = await Promise.all([
        bsGet("/api/outbound/order-shipment-details", { MasterCustomOrderId: shipment.bigshipOrderId }),
        bsGet("/api/outbound/track-order", { CustomGlobalOrderId: shipment.bigshipOrderId }),
      ]);

      const details = detailData.data?.getOrderDetails;
      const rawStatus = details?.status ?? trackData.data?.tag ?? null;
      const awbNumber = details?.AwbNumber ?? trackData.data?.tracking_number ?? shipment.awbNumber ?? null;
      const courier = trackData.data?.courier_name ?? shipment.courier ?? null;
      const status = normalizeStatus(rawStatus);

      // fare_details.amount is the actual shipping cost charged by BigShip
      const fareAmount = trackData.data?.tracking_current_status?.fare_details?.amount;
      const shippingCost = fareAmount ? parseFloat(fareAmount) : shipment.shippingCost ?? null;

      await db.shipment.update({
        where: { id: shipment.id },
        data: { status, awbNumber, courier, shippingCost, lastSynced: new Date() },
      });

      results.push({ id: shipment.id, bigshipOrderId: shipment.bigshipOrderId ?? "", status, ...(shippingCost ? { shippingCost } : {}) });
    } catch (e) {
      results.push({ id: shipment.id, bigshipOrderId: shipment.bigshipOrderId ?? "", status: shipment.status, error: String(e) });
    }
  }

  return NextResponse.json({ synced: results.length, results });
}
