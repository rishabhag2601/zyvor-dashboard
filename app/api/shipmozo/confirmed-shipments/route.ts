import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// "Confirmed Shipment" queue — orders confirmed via any of 5 signals (Shopify
// tag COD_CONFIRMED, 1st Call = Order Confirmed, 2nd Call = Order Confirmed,
// payment type PREPAID, or Shopify tag PPCOD — partial-payment COD, already
// part-paid, no confirmation call needed, same treatment as PREPAID)
// that are shippable (already exist in Shipmozo as a "new_order" — no AWB,
// no courier assigned yet — not shipped/cancelled/RTO/delivered) and that
// actually have a Shipmozo order_id (required by rate-calculator/
// assign-courier; a shipment can't be actioned from this queue without one).
function parseLineItems(raw: string): { title: string; quantity: number }[] {
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((li) => ({ title: String(li.title ?? "Item"), quantity: Number(li.quantity ?? 1) })) : [];
  } catch {
    return [];
  }
}

export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);

  const shipments = await db.shipment.findMany({
    where: { brand, provider: "shipmozo", status: "new_order", courierId: null, orderId: { not: null } },
    orderBy: { orderDate: "desc" },
  });

  const names = shipments.map((s) => s.shopifyOrderName).filter((n): n is string => Boolean(n));
  const [orders, calls] = await Promise.all([
    names.length
      ? db.order.findMany({ where: { name: { in: names } }, select: { name: true, customerName: true, phone: true, tags: true, totalPrice: true, lineItems: true, createdAt: true } })
      : Promise.resolve([]),
    names.length
      ? db.orderCall.findMany({ where: { brand, orderName: { in: names } } })
      : Promise.resolve([]),
  ]);
  const orderMap = new Map(orders.map((o) => [o.name, o]));
  const callMap = new Map<string, { call1?: string; call2?: string }>();
  for (const c of calls) {
    const entry = callMap.get(c.orderName) ?? {};
    if (c.callNumber === 1) entry.call1 = c.outcome; else entry.call2 = c.outcome;
    callMap.set(c.orderName, entry);
  }

  const result = shipments
    .map((s) => {
      const o = s.shopifyOrderName ? orderMap.get(s.shopifyOrderName) : undefined;
      if (!o) return null;
      let tags: string[] = [];
      try { const parsed = JSON.parse(o.tags); if (Array.isArray(parsed)) tags = parsed; } catch { /* malformed */ }
      const calls = s.shopifyOrderName ? callMap.get(s.shopifyOrderName) : undefined;
      const confirmed = tags.includes("COD_CONFIRMED") || calls?.call1 === "ORDER_CONFIRMED" || calls?.call2 === "ORDER_CONFIRMED" || s.paymentType === "PREPAID" || tags.includes("PPCOD");
      if (!confirmed) return null;
      return {
        id: s.id,
        order: s.shopifyOrderName,
        orderId: s.orderId,
        customerName: o.customerName,
        customerPhone: o.phone,
        orderCreatedAt: o.createdAt.toISOString(),
        lineItems: parseLineItems(o.lineItems),
        paymentType: s.paymentType,
        codAmount: s.codAmount,
        orderValue: o.totalPrice,
        consigneePinCode: s.consigneePinCode,
      };
    })
    .filter((r): r is NonNullable<typeof r> => r !== null);

  return NextResponse.json({ ok: true, orders: result });
}
