import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured } from "../client";

// Push a return order (Push-Return-Order API). Recorded locally as a RETURN
// shipment (provider shipmozo, status rto-in-progress marker).
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const body = await req.json();
  if (!body.order_id || body.return_reason_id == null) {
    return NextResponse.json({ error: "order_id and return_reason_id required" }, { status: 400 });
  }

  const resp = await smPost<{ order_id?: string; reference_id?: string }>("/push-return-order", body, brand);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "push-return-order failed", raw: resp }, { status: 400 });
  }

  const orderId = resp.data?.order_id ?? body.order_id;
  const consignee = {
    orderType: body.order_type ?? null,
    consigneeName: body.pickup_name ?? null,
    consigneePhone: body.pickup_phone != null ? String(body.pickup_phone) : null,
    consigneeEmail: body.pickup_email ?? null,
    consigneeAddressLine1: body.pickup_address_line_one ?? null,
    consigneeAddressLine2: body.pickup_address_line_two ?? null,
    consigneePinCode: body.pickup_pin_code != null ? String(body.pickup_pin_code) : null,
    consigneeCity: body.pickup_city ?? null,
    consigneeState: body.pickup_state ?? null,
    productDetail: body.product_detail ? JSON.stringify(body.product_detail) : null,
    weightGrams: body.weight != null ? Number(body.weight) : null,
    lengthCm: body.length != null ? Number(body.length) : null,
    widthCm: body.width != null ? Number(body.width) : null,
    heightCm: body.height != null ? Number(body.height) : null,
    returnReasonId: body.return_reason_id != null ? Number(body.return_reason_id) : null,
    customerRequest: body.customer_request ?? null,
    reasonComment: body.reason_comment ?? null,
  };
  await db.shipment.upsert({
    where: { orderId },
    create: {
      brand,
      provider: "shipmozo",
      orderId,
      referenceId: resp.data?.reference_id ?? orderId,
      shopifyOrderName: body.shopify_order_name ?? null,
      paymentType: body.payment_type ?? null,
      status: "return_initiated",
      orderDate: body.order_date ? new Date(body.order_date) : null,
      ...consignee,
    },
    update: { status: "return_initiated", ...consignee },
  });

  return NextResponse.json({ ok: true, data: resp.data });
}
