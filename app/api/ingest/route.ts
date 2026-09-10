import { NextRequest, NextResponse } from "next/server";
// Legacy ingest endpoint: always writes towish (brand defaults to "towish" throughout), so mainDb.
import { mainDb as db } from "@/lib/db";
import { upsertShopifyMetric, upsertMetaMetric } from "@/lib/dailyMetric";
import { toISTDate } from "@/lib/format";

const AUTH_SECRET = process.env.AUTH_SECRET ?? "dev-secret-change-me";

function checkAuth(req: NextRequest): boolean {
  const auth = req.headers.get("authorization") ?? "";
  return auth === `Bearer ${AUTH_SECRET}`;
}

interface IngestOrder {
  id: string; name: string; createdAt: string; customerName: string;
  totalPrice: number; financialStatus: string; fulfillmentStatus: string;
  lineItemCount: number; lineItems: { title: string; quantity: number }[];
}

interface IngestMetaInsight {
  date: string; spend: number; impressions: number; clicks: number;
  ctr: number; purchases: number; roas: number;
}

export async function POST(req: NextRequest) {
  if (!checkAuth(req)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const orders: IngestOrder[] = body.orders ?? [];
  const metaInsights: IngestMetaInsight[] = body.metaInsights ?? [];

  // Upsert orders
  for (const o of orders) {
    await db.order.upsert({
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
      update: {
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        lineItemCount: o.lineItemCount,
        lineItems: JSON.stringify(o.lineItems),
        totalPrice: o.totalPrice,
      },
    });
  }

  // Recompute shopify daily metrics from full order table
  if (orders.length > 0) {
    const allOrders = await db.order.findMany();
    const byDate: Record<string, { orders: number; revenue: number; quantity: number }> = {};
    for (const o of allOrders) {
      const d = toISTDate(o.createdAt.toISOString());
      if (!byDate[d]) byDate[d] = { orders: 0, revenue: 0, quantity: 0 };
      byDate[d].orders++;
      byDate[d].revenue += o.totalPrice;
      byDate[d].quantity += o.lineItemCount;
    }
    for (const [date, { orders: cnt, revenue, quantity }] of Object.entries(byDate)) {
      await upsertShopifyMetric(date, "towish", cnt, revenue, quantity);
    }
  }

  // Upsert meta insights (brand defaults to towish for legacy ingest)
  for (const m of metaInsights) {
    const brand = (m as { brand?: string }).brand ?? "towish";
    await upsertMetaMetric(m.date, brand, m.spend, m.impressions, m.clicks, m.ctr, m.purchases, m.roas);
  }

  return NextResponse.json({
    ok: true,
    ingested: { orders: orders.length, metaInsights: metaInsights.length },
  });
}
