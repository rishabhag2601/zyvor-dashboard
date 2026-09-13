import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { fetchShopifyProducts } from "@/lib/shopify";

export interface ProductCostRow {
  productId: string;
  title: string;
  status?: string;
  price?: number | null;
  product: number;
  transport: number;
  packaging: number;
  shipping: number;
  transactionFee: number;
  saved: boolean; // whether a cost row exists in the DB
}

// GET /api/product-costs — the store's Shopify catalog merged with saved costs.
// Always attempts a live Shopify fetch (no caching, no query-param gate);
// DB-saved rows are the fallback only when Shopify is unreachable or the
// store has no credentials (fetchShopifyProducts returns null). "Refresh
// from Shopify" (Settings page) just re-calls this same GET — there's
// nothing separate to trigger.
export async function GET() {
  const brand = await getActiveBrand();
  const db = getDb(brand);

  const [saved, live] = await Promise.all([
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (db as any).productCost.findMany({ where: { brand }, orderBy: { title: "asc" } }),
    fetchShopifyProducts(brand),
  ]);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const savedById = new Map<string, any>(saved.map((r: any) => [r.productId, r]));

  const rows: ProductCostRow[] = [];
  if (live && live.length > 0) {
    for (const p of live) {
      const s = savedById.get(p.id);
      rows.push({
        productId: p.id,
        title: p.title,
        status: p.status,
        price: p.price,
        product: s?.product ?? 0,
        transport: s?.transport ?? 0,
        packaging: s?.packaging ?? 0,
        shipping: s?.shipping ?? 0,
        transactionFee: s?.transactionFee ?? 0,
        saved: !!s,
      });
      savedById.delete(p.id);
    }
  }
  // Saved costs whose product no longer exists in Shopify (or Shopify unreachable)
  for (const s of savedById.values()) {
    rows.push({
      productId: s.productId,
      title: s.title.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'),
      product: s.product,
      transport: s.transport,
      packaging: s.packaging,
      shipping: s.shipping,
      transactionFee: s.transactionFee,
      saved: true,
    });
  }

  return NextResponse.json({ brand, shopifyConnected: !!live, products: rows });
}

// PUT /api/product-costs — bulk upsert: { products: [{ productId, title, product, ... }] }
export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json().catch(() => ({}));
  const products: Partial<ProductCostRow>[] = Array.isArray(body?.products) ? body.products : [];
  if (products.length === 0) return NextResponse.json({ error: "products required" }, { status: 400 });

  let saved = 0;
  for (const p of products) {
    if (!p.productId || !p.title) continue;
    const costs = {
      title: p.title,
      product: Number(p.product) || 0,
      transport: Number(p.transport) || 0,
      packaging: Number(p.packaging) || 0,
      shipping: Number(p.shipping) || 0,
      transactionFee: Number(p.transactionFee) || 0,
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (db as any).productCost.upsert({
      where: { brand_productId: { brand, productId: p.productId } },
      update: costs,
      create: { brand, productId: p.productId, ...costs },
    });
    saved++;
  }
  return NextResponse.json({ ok: true, saved });
}
