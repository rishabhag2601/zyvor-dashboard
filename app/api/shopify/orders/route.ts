import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { upsertShopifyMetric } from "@/lib/dailyMetric";
import { MOCK_ORDERS } from "@/lib/data";
import { toISTDate } from "@/lib/format";
import { getActiveBrand } from "@/lib/activeStore";

// Legacy mock-data seed — always towish (gated by brand === "towish" at the call site below).
async function seedOrders() {
  for (const o of MOCK_ORDERS) {
    await getDb("towish").order.upsert({
      where: { id: o.id },
      create: {
        id: o.id, name: o.name,
        createdAt: new Date(o.createdAt),
        customerName: o.customerName,
        totalPrice: o.totalPrice,
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        lineItemCount: o.lineItemCount,
        lineItems: JSON.stringify(o.lineItems),
      },
      update: {},
    });
  }
  // Compute daily shopify metrics from seeded orders
  const byDate: Record<string, { orders: number; revenue: number; quantity: number }> = {};
  for (const o of MOCK_ORDERS) {
    const d = toISTDate(o.createdAt);
    if (!byDate[d]) byDate[d] = { orders: 0, revenue: 0, quantity: 0 };
    byDate[d].orders++;
    byDate[d].revenue += o.totalPrice;
    byDate[d].quantity += o.lineItemCount;
  }
  for (const [date, { orders, revenue, quantity }] of Object.entries(byDate)) {
    await upsertShopifyMetric(date, "towish", orders, revenue, quantity);
  }
}

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const sinceParam = req.nextUrl.searchParams.get("since");
  const untilParam = req.nextUrl.searchParams.get("until");
  const days = parseInt(req.nextUrl.searchParams.get("days") ?? "365", 10);
  const since = sinceParam ? new Date(sinceParam) : new Date(Date.now() - days * 86400000);
  const until = untilParam ? new Date(untilParam + "T23:59:59.999Z") : new Date();

  let rows = await db.order.findMany({
    where: { brand, createdAt: { gte: since, lte: until } },
    orderBy: { createdAt: "desc" },
  });

  // Seed only if no real (gid://) orders exist at all (towish-only legacy path)
  if (rows.length === 0 && brand === "towish") {
    const realCount = await db.order.count({ where: { id: { startsWith: "gid://" } } });
    if (realCount === 0) {
      await seedOrders();
      rows = await db.order.findMany({
        where: { brand, createdAt: { gte: since, lte: until } },
        orderBy: { createdAt: "desc" },
      });
    }
  }

  const names = rows.map((o) => o.name);
  const shipments = names.length
    ? await db.shipment.findMany({ where: { shopifyOrderName: { in: names } }, select: { shopifyOrderName: true, status: true } })
    : [];
  const shipMap = Object.fromEntries(shipments.map((s) => [s.shopifyOrderName, s.status]));

  const orders = rows.map((o) => ({
    id: o.id,
    name: o.name,
    createdAt: o.createdAt.toISOString(),
    customerName: o.customerName,
    totalPrice: o.totalPrice,
    financialStatus: o.financialStatus,
    fulfillmentStatus: o.fulfillmentStatus,
    lineItemCount: o.lineItemCount,
    lineItems: JSON.parse(o.lineItems) as { title: string; quantity: number; productId?: string; sku?: string }[],
    shipmentStatus: shipMap[o.name] ?? null,
  }));

  return NextResponse.json({ source: "db", orders });
}
