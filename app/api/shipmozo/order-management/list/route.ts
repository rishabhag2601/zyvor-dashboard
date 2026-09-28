import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// Order Management list — ONLY pickup-scheduled (awaiting courier pickup,
// AWB generated) orders, for the Action-menu table in the Print Labels tab.
//
// Rebuilt 2026-08-24 (Part 1 of the Print Labels rebuild) to live-reconcile
// from webparex on every load; rebuilt AGAIN 2026-08-26 to go DB-first — that
// live reconcile ran on every plain page open with zero user intent, exactly
// the "webparex-on-page-load" anti-pattern the shared rate limiter
// (lib/rateLimiter.ts) was built to stop feeding. The reconcile itself still
// happens, just moved to a background cron stage (syncPickupPendingReconcile
// in scripts/sync-zyvor.mjs, LOW priority, every 5min tick) instead of
// synchronously blocking this GET. This route now only ever reads the DB;
// `lastSyncedAt` (the cron's last successful reconcile run) lets the UI show
// "Last synced Xs ago" so staleness is visible instead of silently assumed
// fresh. POST /api/shipmozo/order-management/refresh is the only remaining
// path that calls webparex synchronously — explicit user action, HIGH
// priority — for whoever needs fresher-than-5-minutes data right now.
// Once picked up, an order moves to in_transit/delivered/rto/etc and must
// drop out of this list — it no longer belongs in a pickup/label queue.
const MANAGED_STATUSES = ["pickup_scheduled"];
const PICKUP_PENDING_LAST_RUN_KEY = "zyvor:pickup-pending-reconcile:last-run-at";

function parseLineItems(raw: string): { title: string; quantity: number }[] | null {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return arr.map((li) => ({ title: String(li.title ?? "Item"), quantity: Number(li.quantity ?? 1) }));
  } catch {
    return null;
  }
}

function parseOrderTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);

  const dateFrom = req.nextUrl.searchParams.get("dateFrom");
  const dateTo = req.nextUrl.searchParams.get("dateTo");

  const lastRunSetting = await db.setting.findUnique({ where: { key: PICKUP_PENDING_LAST_RUN_KEY } });
  const lastSyncedAt = lastRunSetting?.value ?? null;

  const dateFilter = dateFrom && dateTo
    ? { orderDate: { gte: new Date(`${dateFrom}T00:00:00.000Z`), lte: new Date(`${dateTo}T23:59:59.999Z`) } }
    : {};

  const shipments = await db.shipment.findMany({
    where: { brand, provider: "shipmozo", status: { in: MANAGED_STATUSES }, ...dateFilter },
    orderBy: { orderDate: "desc" },
  });

  const names = shipments.map((s) => s.shopifyOrderName).filter(Boolean) as string[];
  const orders = names.length
    ? await db.order.findMany({ where: { name: { in: names } }, select: { name: true, customerName: true, lineItems: true } })
    : [];
  const orderMap = Object.fromEntries(orders.map((o) => [o.name, o]));

  // Pickup warehouse names for the Print Labels warehouse filter. The
  // Warehouse table is the cache GET /api/shipmozo/warehouses keeps.
  const warehouses = await db.warehouse.findMany({ where: { brand }, select: { shipmozoId: true, addressTitle: true, city: true } });
  const warehouseName = Object.fromEntries(warehouses.map((w) => [w.shipmozoId, [w.addressTitle, w.city].filter(Boolean).join(", ")]));

  const rows = shipments.map((s) => {
    const o = s.shopifyOrderName ? orderMap[s.shopifyOrderName] : undefined;
    // A re-book (cancel + rebook under a new AWB) must NOT read as
    // "printed" — labelPrintedAwb is compared against the CURRENT
    // awbNumber, not just presence of labelPrintedAt.
    const labelPrinted = Boolean(s.labelPrintedAt && s.labelPrintedAwb && s.labelPrintedAwb === s.awbNumber);
    return {
      id: s.id,
      orderId: s.orderId,
      shopifyOrderName: s.shopifyOrderName,
      customerName: o?.customerName ?? s.consigneeName ?? null,
      lineItems: o ? parseLineItems(o.lineItems) : null,
      awbNumber: s.awbNumber,
      courier: s.courier,
      status: s.status,
      paymentType: s.paymentType,
      shippingCost: s.shippingCost,
      codAmount: s.codAmount,
      orderTags: parseOrderTags(s.orderTags),
      shimozoInternalId: s.shimozoInternalId,
      orderDate: s.orderDate,
      labelPrinted,
      labelPrintedAt: labelPrinted ? s.labelPrintedAt : null,
      warehouseId: s.warehouseId,
      warehouseName: s.warehouseId ? (warehouseName[s.warehouseId] ?? `Warehouse ${s.warehouseId}`) : null,
    };
  });

  return NextResponse.json({ ok: true, rows, total: rows.length, lastSyncedAt });
}
