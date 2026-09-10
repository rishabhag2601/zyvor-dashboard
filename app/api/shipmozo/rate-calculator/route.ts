import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured } from "../client";

// Calculate courier rates for a shipment. Returns the raw courier list so the
// UI can show options + courier_id (needed for Assign-Courier). Every quote is
// logged (request + response) for future rate-shopping analysis — nothing
// consumes ShipmozoRateQuote yet.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const body = await req.json();
  // delivery_pincode is only required for a from-scratch quote — when
  // order_id is given, Shipmozo already knows the order's own delivery
  // pincode/weight/value and an empty delivery_pincode is accepted
  // (confirmed live 2026-08-18 against a real "new_order"-status order).
  if (!body.pickup_pincode || (!body.delivery_pincode && !body.order_id)) {
    return NextResponse.json({ error: "pickup_pincode required (delivery_pincode required unless order_id is given)" }, { status: 400 });
  }
  const resp = await smPost("/rate-calculator", body, brand);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "rate-calculator failed", raw: resp }, { status: 400 });
  }
  // Best-effort audit log only — nothing reads ShipmozoRateQuote yet (see
  // module comment). A DB write hiccup here (confirmed live 2026-08-18:
  // a SocketTimeout under concurrent load) must never take down a request
  // that already got a real, successful quote back from Shipmozo.
  try {
    await db.shipmozoRateQuote.create({
      data: {
        brand,
        orderId: body.order_id || null,
        pickupPincode: String(body.pickup_pincode),
        deliveryPincode: String(body.delivery_pincode),
        paymentType: body.payment_type ?? "",
        shipmentType: body.shipment_type ?? "",
        orderAmount: body.order_amount != null ? Number(body.order_amount) : null,
        weightGrams: body.weight != null ? Number(body.weight) : null,
        dimensions: JSON.stringify(body.dimensions ?? []),
        response: JSON.stringify(resp.data ?? null),
      },
    });
  } catch (err) {
    console.error("[rate-calculator] audit log write failed (non-fatal):", err instanceof Error ? err.message : err);
  }
  return NextResponse.json({ ok: true, data: resp.data });
}
