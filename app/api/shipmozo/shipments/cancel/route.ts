import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { cancelShipmentForBrand } from "../../shipment-cancel";

// Real, irreversible cancel against the Shimozo panel. Body: { shipmentId }
// (our own Shipment.id, not orderId/AWB). Always writes a ShipmentCancelLog
// row — success or failure — before responding, so there's an audit trail
// even when Shimozo rejects the request.
//
// Thin wrapper — all real logic lives in cancelShipmentForBrand
// (../../shipment-cancel.ts), shared with the voice-agent cancel-order
// endpoint's auto-cancel path, which can't hit this route directly (no
// session cookie for getActiveBrand() to read).
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const body = await req.json().catch(() => ({}));
  const shipmentId = Number(body?.shipmentId);
  const cancelChannelOrder = body?.cancelChannelOrder === true;

  const result = await cancelShipmentForBrand(brand, shipmentId, cancelChannelOrder);
  return NextResponse.json(result.body, { status: result.httpStatus });
}
