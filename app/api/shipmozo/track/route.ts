import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, smOk, isShipmozoConfigured, V1_PRIORITY } from "../client";
import { normalizeStatus } from "../status";

interface ScanDetail {
  status?: string;
  date?: string; // live API's actual timestamp key (PDF documents status_time)
  location?: string;
  remark?: string;
  [key: string]: unknown;
}

interface TrackData {
  order_id?: string;
  awb_number?: string;
  expected_delivery_date?: string | null;
  current_status?: string;
  scan_detail?: ScanDetail[];
}

// Track an order by AWB number. GET /api/shipmozo/track?awb=GGN9000181640
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const awb = req.nextUrl.searchParams.get("awb");
  if (!awb) return NextResponse.json({ error: "awb required" }, { status: 400 });

  const resp = await smGet<TrackData>(`/track-order?awb_number=${encodeURIComponent(awb)}`, brand, V1_PRIORITY.HIGH);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "track-order failed" }, { status: 400 });
  }

  const data = resp.data;
  const orderId = data?.order_id ?? null;
  if (orderId) {
    await db.shipment.updateMany({
      where: { orderId },
      data: {
        status: data?.current_status ? normalizeStatus(data.current_status) : undefined,
        expectedDelivery: data?.expected_delivery_date ? new Date(data.expected_delivery_date) : undefined,
        statusUpdatedAt: new Date(),
      },
    });
    const scans = data?.scan_detail ?? [];
    if (scans.length > 0) {
      await Promise.all(scans.map((s) => db.shipmentTrackingEvent.create({
        data: {
          brand,
          orderId,
          awbNumber: data?.awb_number ?? awb,
          eventTime: s.date ?? null,
          status: s.status ?? null,
          location: s.location ?? null,
          remark: s.remark ?? null,
          raw: JSON.stringify(s),
        },
      })));
    }
  }

  return NextResponse.json({ ok: true, data: resp.data });
}
