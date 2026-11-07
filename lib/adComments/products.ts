// The live Shopify catalog for social replies: the same first-variant price
// Settings → Product Costs shows (owner, 2026-11-07: "mention the selling
// price"), and which product a post sells, so "kitne ka hai?" gets the
// right price. Prices are never typed by the model from memory.
import { fetchShopifyProducts } from "../shopify";
import type { StoreId } from "../stores";

export interface CatalogProduct { id: string; title: string; handle: string; price: number; url: string }

export const STORE_URL = "https://zyvor.fashion";

// Prepaid offer the replies may mention (owner, 2026-11-07).
export const PREPAID_DISCOUNT_PCT = 10;

const TTL_MS = 10 * 60_000;
const cache = new Map<string, { at: number; products: CatalogProduct[] }>();

// Active products with a price. Throws when Shopify can't be read, so a
// price reply is never built from an empty or stale-looking catalog.
export async function getCatalog(brand: StoreId): Promise<CatalogProduct[]> {
  const hit = cache.get(brand);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.products;
  const live = await fetchShopifyProducts(brand);
  if (!live) throw new Error("Shopify catalog unavailable");
  const products = live
    .filter((p) => p.status === "ACTIVE" && p.price != null && p.price > 0)
    .map((p) => ({ id: p.id, title: p.title, handle: p.handle ?? "", price: p.price as number, url: p.handle ? `${STORE_URL}/products/${p.handle}` : STORE_URL }));
  cache.set(brand, { at: Date.now(), products });
  return products;
}

const norm = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

// The product a post sells: the ad's landing page handle first, else a
// product whose full title appears in the post's caption line. "" = unknown.
export function productForPost(catalog: CatalogProduct[], landingUrl: string, title: string): string {
  const handle = landingUrl.match(/\/products\/([^/?#]+)/)?.[1];
  if (handle) {
    const p = catalog.find((x) => x.handle === handle);
    if (p) return p.id;
  }
  const t = norm(title);
  if (!t) return "";
  const hits = catalog.filter((x) => norm(x.title).length > 6 && t.includes(norm(x.title)));
  return hits.length === 1 ? hits[0].id : "";
}

export function inr(n: number): string {
  return `₹${Math.round(n).toLocaleString("en-IN")}`;
}
