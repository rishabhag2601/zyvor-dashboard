import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import type { StoreId } from "@/lib/stores";

// Dropdown option lists for the Shipments tab's filter row. Only `courier`
// and `orderTags` are genuinely data-driven (free text from webparex) —
// status/paymentType/codStatus/call1/call2/trackingBroken are fixed enums
// already hardcoded in the frontend (STATUS_MAP, CALL_OUTCOMES, etc.) and
// don't need a query. Cached 2 min per brand — same TTL as
// computeCustomerOrderCounts in ../route.ts, for the same reason (Shipments
// tab reload shouldn't re-scan every time).
const facetsCache = new Map<StoreId, { at: number; courier: string[]; orderTags: string[]; items: string[] }>();
const FACETS_CACHE_TTL_MS = 2 * 60_000;

function parseOrderTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

function parseLineItemTitles(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((li) => String(li.title ?? "")).filter(Boolean);
  } catch {
    return [];
  }
}

export async function GET() {
  const brand = await getActiveBrand();
  const cached = facetsCache.get(brand);
  if (cached && Date.now() - cached.at < FACETS_CACHE_TTL_MS) {
    return NextResponse.json({ courier: cached.courier, orderTags: cached.orderTags, items: cached.items });
  }

  const db = getDb(brand);
  const rows: { courier: string | null; orderTags: string | null; shopifyOrderName: string | null }[] = await db.shipment.findMany({
    where: { brand, provider: "shipmozo" },
    select: { courier: true, orderTags: true, shopifyOrderName: true },
  });

  const courierSet = new Set<string>();
  const tagSet = new Set<string>();
  for (const r of rows) {
    if (r.courier) courierSet.add(r.courier);
    for (const t of parseOrderTags(r.orderTags)) tagSet.add(t);
  }

  const names = [...new Set(rows.map((r) => r.shopifyOrderName).filter(Boolean) as string[])];
  const itemSet = new Set<string>();
  if (names.length) {
    const orders = await db.order.findMany({ where: { brand, name: { in: names } }, select: { lineItems: true } });
    for (const o of orders) {
      for (const t of parseLineItemTitles(o.lineItems)) itemSet.add(t);
    }
  }

  const courier = [...courierSet].sort();
  const orderTags = [...tagSet].sort();
  const items = [...itemSet].sort();
  facetsCache.set(brand, { at: Date.now(), courier, orderTags, items });
  return NextResponse.json({ courier, orderTags, items });
}
