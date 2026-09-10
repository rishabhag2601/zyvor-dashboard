import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { fetchAllVariants } from "@/lib/inventoryShopify";

// Hero-product tracker: NET items sold per variant, joined against LIVE
// current inventory (same source as the Inventory tab, lib/inventoryShopify's
// fetchAllVariants — no local cache, so stock is always current). Sales data
// comes entirely from zyvor.db (Order.lineItems for gross, RefundLineItem for
// refunds — both populated by scripts/sync-zyvor.mjs) — zero live Shopify
// calls for the sales side, so this is fast even over "All time."
//
// Verified live against ShopifyQL (`FROM sales SHOW net_items_sold GROUP BY
// product_title, product_variant_title`) — matched exactly (747/747 total,
// every one of 37 rows for 2026-08-03→2026-09-01; 403/403 for
// 2026-08-01→2026-08-15) only after landing on the real formula:
//
//   net_items_sold(range) = SUM(line_item.quantity WHERE order.createdAt IN range)
//                          − SUM(refundLineItem.quantity WHERE refund.createdAt IN range)
//
// These are TWO INDEPENDENT date-scoped sums, not "orders created in range,
// netted against their own refunds regardless of when the refund happened."
// A refund/cancellation that lands AFTER a historical window has closed does
// NOT retroactively reduce that window's count — proven with two orders that
// looked identical (both "cancelled, ₹0 VOID transaction, restockType
// CANCEL") but had opposite netting outcomes purely because one was refunded
// same-IST-day (nets out) and the other the next day (doesn't net out for
// the day it was sold). Transaction kind (VOID vs REFUND) and restockType
// turned out to be irrelevant signals — every refund line item nets, dated
// solely by refund.createdAt. See schema.prisma's RefundLineItem model.
//
// Date range uses IST day boundaries, not naive UTC — Shopify's SINCE/UNTIL
// are IST calendar days; a UTC-midnight boundary silently mis-buckets ~5.5h
// of orders/refunds at each edge.
interface LineItem {
  title: string;
  quantity: number;
  productId?: string;
  variantId?: string;
  variantTitle?: string;
  sku?: string;
}

interface Agg {
  productTitle: string;
  variantTitle: string | null;
  variantId: string | null;
  netQty: number;
}

function keyFor(productTitle: string, variantId: string | null | undefined, variantTitle: string | null | undefined): string {
  return variantId ? variantId : `title::${productTitle}::${variantTitle ?? ""}`;
}

export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ ok: false, error: "Product Quantity tab is Zyvor-only" }, { status: 403 });
  }

  try {
    const db = getDb(brand);
    const start = req.nextUrl.searchParams.get("start") ?? "2000-01-01";
    const end = req.nextUrl.searchParams.get("end") ?? new Date().toISOString().slice(0, 10);

    // IST day boundaries — gte is IST midnight of `start`, lt is IST midnight
    // of the day AFTER `end` (exclusive upper bound).
    const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
    const istDayStartUTC = (dateStr: string) => new Date(Date.parse(`${dateStr}T00:00:00.000Z`) - IST_OFFSET_MS);
    const gte = istDayStartUTC(start);
    const lt = new Date(istDayStartUTC(end).getTime() + 24 * 60 * 60 * 1000);
    if (Number.isNaN(gte.getTime()) || Number.isNaN(lt.getTime())) {
      return NextResponse.json({ ok: false, error: `Invalid date range: ${start} → ${end}` }, { status: 400 });
    }

    const [orders, refunds] = await Promise.all([
      db.order.findMany({ where: { brand, createdAt: { gte, lt } }, select: { lineItems: true } }),
      db.refundLineItem.findMany({ where: { brand, refundDate: { gte, lt } }, select: { productTitle: true, variantId: true, variantTitle: true, quantity: true } }),
    ]);

    const netByKey = new Map<string, Agg>();
    let parseFailures = 0;
    for (const o of orders) {
      let items: LineItem[];
      try {
        items = JSON.parse(o.lineItems);
      } catch {
        parseFailures++;
        continue;
      }
      for (const li of items) {
        const key = keyFor(li.title, li.variantId, li.variantTitle);
        const e = netByKey.get(key) ?? { productTitle: li.title, variantTitle: li.variantTitle ?? null, variantId: li.variantId ?? null, netQty: 0 };
        e.netQty += li.quantity;
        netByKey.set(key, e);
      }
    }
    for (const r of refunds) {
      const key = keyFor(r.productTitle, r.variantId || null, r.variantTitle);
      const e = netByKey.get(key) ?? { productTitle: r.productTitle, variantTitle: r.variantTitle ?? null, variantId: r.variantId || null, netQty: 0 };
      e.netQty -= r.quantity;
      netByKey.set(key, e);
    }

    // Live current inventory — same call the Inventory tab makes, no cache.
    let inventory: Awaited<ReturnType<typeof fetchAllVariants>> | null = null;
    let inventoryError: string | null = null;
    try {
      inventory = await fetchAllVariants(brand);
    } catch (err) {
      inventoryError = err instanceof Error ? err.message : "Shopify inventory fetch failed";
    }

    const rowsByKey = new Map<string, { itemName: string; productTitle: string; variantTitle: string | null; variantId: string | null; netItemsSold: number; currentStock: number | null }>();

    // Base: every live variant, even ones with zero net-sold this range.
    for (const v of inventory ?? []) {
      const displayVariant = v.variantTitle && v.variantTitle !== "Default Title" ? v.variantTitle : null;
      rowsByKey.set(v.variantId, {
        itemName: displayVariant ? `${v.productTitle} – ${displayVariant}` : v.productTitle,
        productTitle: v.productTitle,
        variantTitle: displayVariant,
        variantId: v.variantId,
        netItemsSold: 0,
        currentStock: v.quantity,
      });
    }

    // Single-live-variant products, keyed by title — lets a sales row that
    // lost its variantId (e.g. a corrupted/partial sync — see the 2026-09-08
    // postmortem on scripts/backfill-zyvor.mjs) still land on the right
    // product instead of spawning a phantom dash row. Only safe when the
    // product has exactly one live variant; a genuinely multi-variant
    // product can't be disambiguated by title alone, so those are left
    // alone below and keep their real per-variant rows.
    const soleVariantByTitle = new Map<string, string>();
    for (const v of inventory ?? []) {
      soleVariantByTitle.set(v.productTitle, soleVariantByTitle.has(v.productTitle) ? "__multi__" : v.variantId);
    }

    // Overlay/merge net-sold quantities — covers both live variants (by
    // variantId) and variants no longer in the live catalog (added with
    // currentStock:null — sold historically but not silently dropped).
    for (const [key, agg] of netByKey) {
      let existing = agg.variantId ? rowsByKey.get(agg.variantId) : undefined;
      if (!existing && !agg.variantId) {
        // No variantId on this aggregate — fall back to the product's sole
        // live variant, if it has exactly one, rather than a dash row.
        const soleVariantId = soleVariantByTitle.get(agg.productTitle);
        if (soleVariantId && soleVariantId !== "__multi__") existing = rowsByKey.get(soleVariantId);
      }
      if (existing) {
        existing.netItemsSold += agg.netQty;
      } else {
        rowsByKey.set(key, {
          itemName: agg.variantTitle ? `${agg.productTitle} – ${agg.variantTitle}` : agg.productTitle,
          productTitle: agg.productTitle,
          variantTitle: agg.variantTitle,
          variantId: agg.variantId,
          netItemsSold: agg.netQty,
          currentStock: null,
        });
      }
    }

    const rows = [...rowsByKey.values()].sort((a, b) => b.netItemsSold - a.netItemsSold);

    return NextResponse.json({
      ok: true,
      range: { start, end },
      rows,
      inventoryError,
      parseFailures,
    });
  } catch (err) {
    console.error("shipmozo/product-quantity failed:", err);
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : "Failed to compute product quantity" }, { status: 500 });
  }
}
