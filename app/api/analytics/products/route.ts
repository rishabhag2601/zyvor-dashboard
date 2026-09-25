import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { fetchShopifyProducts, type ShopifyProduct } from "@/lib/shopify";
import { toISTDate, todayIST } from "@/lib/format";
import type { StoreId } from "@/lib/stores";

// Analytics → product sales speed (2026-09-25). Answers "which products sell
// fastest?" so the owner can decide which products to push. Per product:
// units / orders / revenue in the selected range, units per day (counted from
// launch when the product launched inside the range, so a new product isn't
// punished for days it didn't exist), days from launch to its first 10 sales
// (all time), this week vs last week, and delivery success of its shipped
// orders. Cancelled orders are excluded. Launch date = the product's Shopify
// createdAt, else its first sale.

interface LineItem { title: string; quantity: number; productId?: string; price?: number }

export interface ProductVelocity {
  key: string;
  title: string;
  imageUrl: string | null;
  status: string | null;
  launchedAt: string;         // YYYY-MM-DD (IST)
  launchSource: "shopify" | "first_sale";
  daysTo10: number | null;    // days from launch to the 10th unit sold (all time); null if not reached
  units: number;
  orders: number;
  revenue: number;
  activeDays: number;         // days in range the product was on sale
  unitsPerDay: number;
  last7: number;              // units in the 7 days ending at the range end
  prev7: number;              // units in the 7 days before that
  delivered: number;          // shipped orders in range that were delivered
  returned: number;           // ... that came back (RTO / return)
  deliveryRate: number | null;
  daily: number[];            // units per day across the range (oldest first)
}

const DAY = 86_400_000;
const RETURNED = new Set(["rto", "return_initiated", "undelivered"]);

function normTitle(t: string): string {
  return t.toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim();
}
function istDayIndex(dateStr: string): number {
  return Math.round(Date.parse(`${dateStr}T00:00:00Z`) / DAY);
}

// Shopify product list changes rarely; cache per brand for 10 minutes.
const productCache = new Map<StoreId, { at: number; products: ShopifyProduct[] }>();
async function shopifyProducts(brand: StoreId): Promise<ShopifyProduct[]> {
  const hit = productCache.get(brand);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.products;
  const products = (await fetchShopifyProducts(brand)) ?? [];
  productCache.set(brand, { at: Date.now(), products });
  return products;
}

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const until = req.nextUrl.searchParams.get("until") || todayIST();
  const since = req.nextUrl.searchParams.get("since") || toISTDate(new Date(Date.parse(`${until}T00:00:00Z`) - 29 * DAY).toISOString());
  const startIdx = istDayIndex(since);
  const endIdx = istDayIndex(until);
  if (!(endIdx >= startIdx)) return NextResponse.json({ error: "since must be on or before until" }, { status: 400 });
  const rangeDays = endIdx - startIdx + 1;

  const db = getDb(brand);
  const [orders, catalog] = await Promise.all([
    db.order.findMany({ where: { brand, cancelledAt: null }, select: { name: true, createdAt: true, lineItems: true }, orderBy: { createdAt: "asc" } }),
    shopifyProducts(brand).catch(() => [] as ShopifyProduct[]),
  ]);
  const byId = new Map(catalog.map((p) => [p.id, p]));
  const byTitle = new Map(catalog.map((p) => [normTitle(p.title), p]));

  type Acc = {
    key: string; title: string; product: ShopifyProduct | undefined;
    firstSaleIdx: number; cumulative: number; tenthIdx: number | null;
    units: number; orderNames: Set<string>; revenue: number; daily: number[]; last7: number; prev7: number;
  };
  const acc = new Map<string, Acc>();

  for (const o of orders) {
    let items: LineItem[] = [];
    try { items = JSON.parse(o.lineItems as unknown as string); } catch { continue; }
    if (!Array.isArray(items)) continue;
    const dayIdx = istDayIndex(toISTDate(o.createdAt.toISOString()));
    for (const li of items) {
      const qty = Number(li.quantity) || 0;
      if (qty <= 0 || !li.title) continue;
      const product = (li.productId && byId.get(String(li.productId))) || byTitle.get(normTitle(li.title));
      const key = product ? `p:${product.id}` : li.productId ? `p:${li.productId}` : `t:${normTitle(li.title)}`;
      let a = acc.get(key);
      if (!a) {
        a = { key, title: product?.title ?? li.title, product, firstSaleIdx: dayIdx, cumulative: 0, tenthIdx: null,
          units: 0, orderNames: new Set(), revenue: 0, daily: new Array(rangeDays).fill(0), last7: 0, prev7: 0 };
        acc.set(key, a);
      }
      a.cumulative += qty;
      if (a.tenthIdx === null && a.cumulative >= 10) a.tenthIdx = dayIdx;
      if (dayIdx >= startIdx && dayIdx <= endIdx) {
        a.units += qty;
        a.orderNames.add(o.name);
        a.revenue += (Number(li.price) || 0) * qty;
        a.daily[dayIdx - startIdx] += qty;
      }
      if (dayIdx > endIdx - 7 && dayIdx <= endIdx) a.last7 += qty;
      else if (dayIdx > endIdx - 14 && dayIdx <= endIdx - 7) a.prev7 += qty;
    }
  }

  // Delivery outcome of the orders each product appears in (range only).
  const inRange = [...acc.values()].filter((a) => a.units > 0);
  const allNames = [...new Set(inRange.flatMap((a) => [...a.orderNames]))];
  const shipments = allNames.length
    ? await db.shipment.findMany({ where: { brand, shopifyOrderName: { in: allNames } }, select: { shopifyOrderName: true, status: true } })
    : [];
  const statusByOrder = new Map(shipments.map((s) => [s.shopifyOrderName, s.status]));

  const products: ProductVelocity[] = inRange.map((a): ProductVelocity => {
    const shopifyLaunch = a.product?.createdAt ? istDayIndex(toISTDate(a.product.createdAt)) : null;
    const launchIdx = shopifyLaunch !== null && shopifyLaunch <= a.firstSaleIdx ? shopifyLaunch : a.firstSaleIdx;
    const activeDays = Math.max(1, endIdx - Math.max(startIdx, launchIdx) + 1);
    let delivered = 0, returned = 0;
    for (const n of a.orderNames) {
      const st = statusByOrder.get(n);
      if (st === "delivered") delivered++;
      else if (st && RETURNED.has(st)) returned++;
    }
    return {
      key: a.key,
      title: a.title,
      imageUrl: a.product?.imageUrl ?? null,
      status: a.product?.status ?? null,
      launchedAt: new Date(launchIdx * DAY).toISOString().slice(0, 10),
      launchSource: launchIdx === shopifyLaunch ? "shopify" : "first_sale",
      daysTo10: a.tenthIdx === null ? null : Math.max(0, a.tenthIdx - launchIdx),
      units: a.units,
      orders: a.orderNames.size,
      revenue: Math.round(a.revenue),
      activeDays,
      unitsPerDay: Math.round((a.units / activeDays) * 100) / 100,
      last7: a.last7,
      prev7: a.prev7,
      delivered,
      returned,
      deliveryRate: delivered + returned >= 3 ? Math.round((delivered / (delivered + returned)) * 100) : null,
      daily: a.daily,
    };
  }).sort((x, y) => y.unitsPerDay - x.unitsPerDay || y.units - x.units);

  return NextResponse.json({
    brand,
    range: { since, until, days: rangeDays },
    totals: {
      products: products.length,
      units: products.reduce((s, p) => s + p.units, 0),
      revenue: products.reduce((s, p) => s + p.revenue, 0),
    },
    products,
  });
}
