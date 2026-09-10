import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smPost, smOk, isShipmozoConfigured } from "../client";

// Push a new order to Shipmozo (Push-Order API) and record it locally so it
// shows up in the shipments table + sync loop.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const body = await req.json();

  if (!body.order_id) {
    return NextResponse.json({ error: "order_id required" }, { status: 400 });
  }

  const resp = await smPost<{ order_id?: string; reference_id?: string }>("/push-order", body, brand);
  if (!smOk(resp)) {
    return NextResponse.json({ error: resp.message ?? "push-order failed", raw: resp }, { status: 400 });
  }

  const orderId = resp.data?.order_id ?? body.order_id;
  const consignee = {
    orderType: body.order_type ?? null,
    consigneeName: body.consignee_name ?? null,
    consigneePhone: body.consignee_phone != null ? String(body.consignee_phone) : null,
    consigneeAlternatePhone: body.consignee_alternate_phone != null ? String(body.consignee_alternate_phone) : null,
    consigneeEmail: body.consignee_email ?? null,
    consigneeAddressLine1: body.consignee_address_line_one ?? null,
    consigneeAddressLine2: body.consignee_address_line_two ?? null,
    consigneePinCode: body.consignee_pin_code != null ? String(body.consignee_pin_code) : null,
    consigneeCity: body.consignee_city ?? null,
    consigneeState: body.consignee_state ?? null,
    productDetail: body.product_detail ? JSON.stringify(body.product_detail) : null,
    weightGrams: body.weight != null ? Number(body.weight) : null,
    lengthCm: body.length != null ? Number(body.length) : null,
    widthCm: body.width != null ? Number(body.width) : null,
    heightCm: body.height != null ? Number(body.height) : null,
    gstEwaybillNumber: body.gst_ewaybill_number ?? null,
    gstinNumber: body.gstin_number ?? null,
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
      codAmount: body.cod_amount ? parseFloat(body.cod_amount) : null,
      warehouseId: body.warehouse_id ? String(body.warehouse_id) : null,
      orderDate: body.order_date ? new Date(body.order_date) : null,
      status: "pending",
      ...consignee,
    },
    update: {
      referenceId: resp.data?.reference_id ?? undefined,
      shopifyOrderName: body.shopify_order_name ?? undefined,
      paymentType: body.payment_type ?? undefined,
      warehouseId: body.warehouse_id ? String(body.warehouse_id) : undefined,
      ...consignee,
    },
  });

  return NextResponse.json({ ok: true, data: resp.data });
}
