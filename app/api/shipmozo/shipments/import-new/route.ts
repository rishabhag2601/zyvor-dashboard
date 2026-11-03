import { orderNumberOf } from "@/lib/orderName";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { smGet, isShipmozoConfigured, V1_PRIORITY } from "../../client";
import { normalizeStatus } from "../../status";

// Step 1 of the "Fetch New Orders" button (app/[store]/shipping/page.tsx's
// fetchNewOrders) — on-demand version of scripts/sync-zyvor.mjs's Stage 3
// (importNewShipments), which otherwise only runs on the 5-min cron. Creates
// a local Shipment row for any order that doesn't have one at all yet — this
// v1-API candidate-guess lookup often can't resolve a BRAND-NEW order
// Shimozo hasn't finished ingesting (same limitation the cron itself has,
// confirmed live 2026-09-16 against a real fresh order), so the row is
// still created even unenriched (status "pending", orderId null) rather
// than skipped, same as the cron's own behavior. The button's step 2 (the
// existing /api/shipmozo/shipments/sync route, webparex panel/ref_order_id-
// matched) is what actually enriches it — proven live that step alone can
// finish a shell row this route (or the cron) left blank. Logic mirrors
// importNewShipments() exactly (same candidate-prefix matching against
// /get-order-detail, same fulfilled-order skip rule, same field mapping) —
// if one changes, the other should too.
//
// Known gap: no cross-process lock with the cron's own Stage 3 (which has
// one via logs/zyvor-db.lock) — a click landing in the same instant as a
// cron tick could theoretically create two Shipment rows for the same
// order, since shopifyOrderName isn't a unique column. Not fixed here
// (narrow window, self-correcting on the next status sync at worst, and no
// existing single-order route shares that lock either); worth building if
// duplicates are ever actually observed.
interface SmOrderDetail {
  order_id?: string;
  order_status?: string;
  payment_type?: string;
  total_shipping_charges?: string | number;
  collectable_amount?: string | number;
  shipping_details?: { awb_number?: string; courier_company?: string; lr_number?: string | null };
}

export async function POST() {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const t0 = Date.now();

  if (!(await isShipmozoConfigured(brand))) {
    return NextResponse.json({ error: "not_configured", message: "Shipmozo v1 API key not configured" }, { status: 503 });
  }

  const prefixRow = await db.setting.findUnique({ where: { key: `${brand}:shipmozo_order_prefix` } });
  let orderPrefix = prefixRow?.value?.trim() ?? "";

  const [orders, existing] = await Promise.all([
    db.order.findMany({ where: { brand }, orderBy: { createdAt: "desc" } }),
    db.shipment.findMany({ where: { brand, provider: "shipmozo" }, select: { shopifyOrderName: true } }),
  ]);
  const existingNames = new Set(existing.map((s) => s.shopifyOrderName).filter(Boolean));
  const toImport = orders.filter((o) => !existingNames.has(o.name) && o.fulfillmentStatus !== "fulfilled");

  let imported = 0, enriched = 0, notFound = 0;
  for (const order of toImport) {
    const num = orderNumberOf(order.name);
    const candidates = [...(orderPrefix ? [`${orderPrefix}${num}`] : []), order.name, num];
    let detail: SmOrderDetail | null = null;
    let resolvedOrderId: string | null = null;
    for (const candidate of candidates) {
      const resp = await smGet<SmOrderDetail[] | SmOrderDetail>(`/get-order-detail/${encodeURIComponent(candidate)}`, brand, V1_PRIORITY.HIGH);
      const rows = Array.isArray(resp.data) ? resp.data : resp.data ? [resp.data] : [];
      if (resp.result === "1" && rows.length > 0) {
        detail = rows[0];
        resolvedOrderId = detail.order_id ?? candidate;
        if (!orderPrefix && resolvedOrderId.endsWith(num) && resolvedOrderId.length > num.length) {
          orderPrefix = resolvedOrderId.slice(0, resolvedOrderId.length - num.length);
          await db.setting.upsert({
            where: { key: `${brand}:shipmozo_order_prefix` },
            update: { value: orderPrefix },
            create: { key: `${brand}:shipmozo_order_prefix`, value: orderPrefix },
          });
        }
        break;
      }
    }
    if (!detail) notFound++;

    const awbNumber = detail?.shipping_details?.awb_number ?? null;
    const courier = detail?.shipping_details?.courier_company ?? null;
    const lrNumber = detail?.shipping_details?.lr_number ?? null;
    const status = detail?.order_status ? normalizeStatus(detail.order_status) : "pending";
    const paymentType = detail?.payment_type?.toUpperCase() ?? (order.financialStatus === "paid" ? "PREPAID" : null);
    const shippingCost = detail?.total_shipping_charges != null ? Number(detail.total_shipping_charges) : null;
    const codAmount = detail?.collectable_amount != null ? Number(detail.collectable_amount) : null;

    await db.shipment.create({
      data: {
        brand, provider: "shipmozo", shopifyOrderName: order.name, orderDate: order.createdAt,
        orderId: resolvedOrderId, referenceId: resolvedOrderId, awbNumber, courier, lrNumber, status, paymentType,
        shippingCost, codAmount, pickupScheduled: ["pickup_scheduled", "picked_up"].includes(status), lastSynced: detail ? new Date() : null,
      },
    });
    imported++;
    if (detail) enriched++;
  }

  return NextResponse.json({ ok: true, imported, enriched, notFound, candidatesChecked: toImport.length, elapsedMs: Date.now() - t0 });
}
