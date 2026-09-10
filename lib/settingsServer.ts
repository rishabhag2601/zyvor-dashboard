// Server-side accessors for per-store settings and product costs.
// Mirrors the resolution logic of /api/settings: "{brand}:{key}" rows win,
// towish additionally falls back to legacy un-prefixed keys.
// Setting always reads from mainDb (not brand-routed): it mixes global keys
// (bigship_*, meta_advisor_cache_*) with "<brand>:key" prefixed rows, all in
// one shared table — see lib/db.ts.
import { mainDb, getDb } from "./db";
import type { StoreId } from "./stores";
import type { ProductCostEntry } from "./costs";

export async function getBrandSettings(brand: string): Promise<Record<string, string>> {
  const settings = await mainDb.setting.findMany();
  const obj: Record<string, string> = {};
  const prefix = `${brand}:`;
  if (brand === "towish") {
    for (const s of settings) {
      if (s.key.includes(":") || s.key.startsWith("meta_advisor_cache_")) continue;
      obj[s.key] = s.value;
    }
  }
  for (const s of settings) {
    if (s.key.startsWith(prefix)) obj[s.key.slice(prefix.length)] = s.value;
  }
  return obj;
}

export async function getBrandProductCosts(brand: string): Promise<ProductCostEntry[]> {
  const db = getDb(brand as StoreId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows = await (db as any).productCost.findMany({ where: { brand } });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return rows.map((r: any) => ({
    productId: r.productId,
    title: r.title,
    product: r.product,
    transport: r.transport,
    packaging: r.packaging,
    shipping: r.shipping,
    transactionFee: r.transactionFee,
    saved: true,
  }));
}
