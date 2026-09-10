// Towish storefront collections/products for the public track.towish.in
// "Pair It With" upsell row (shown only after a successful track). Live
// Shopify data, no local table — deliberately a standalone copy of
// lib/shopifyCollections.ts's structure (same caching/classification/
// round-robin-pairing approach, confirmed to work well for Zyvor) rather
// than an import, so Towish's own category list (home decor, not jewelry)
// and collection handles can evolve independently of Zyvor's file.
//
// Real collections confirmed live via Admin API 2026-09-05:
//   cozy-corner-ottomans  "Classic Cozy Corner Ottomans"  (9 products)
//   chopping-board        "Chopping Board"                (9 products)
//   kitchen-decor         "Home Style"                     (3 products)
//   comfycube-collection-ottomans "Premium Pouf Collection" (0 products — excluded, nothing to pull)
import { getAdminContext } from "./shopify";

const BRAND = "towish" as const;
const API_VERSION = "2024-01";

export type Category = "ottoman" | "chopping_board" | "kitchen_decor";

const ALL_CATEGORIES: Category[] = ["ottoman", "chopping_board", "kitchen_decor"];

const CATEGORY_COLLECTIONS: { category: Category; handle: string }[] = [
  { category: "ottoman", handle: "cozy-corner-ottomans" },
  { category: "chopping_board", handle: "chopping-board" },
  { category: "kitchen_decor", handle: "kitchen-decor" },
];
const CATEGORY_HANDLE: Record<Category, string> = Object.fromEntries(CATEGORY_COLLECTIONS.map((c) => [c.category, c.handle])) as Record<Category, string>;

export interface StorefrontProduct {
  id: string;
  title: string;
  handle: string;
  imageUrl: string | null;
  price: string | null;
  currency: string | null;
  // Numeric id of the product's sole variant, set only when the product has
  // exactly one variant — safe to add straight to cart. Multi-variant
  // products get null here and the storefront links to the product page
  // instead so the customer can pick.
  variantId: string | null;
}

async function shopifyGql<T = unknown>(query: string): Promise<T> {
  const ctx = await getAdminContext(BRAND);
  if (!ctx) throw new Error("Shopify not configured for towish");
  const res = await fetch(`https://${ctx.domain}/admin/api/${API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const data = await res.json();
  if (data?.errors) throw new Error(`Shopify GraphQL error: ${JSON.stringify(data.errors)}`);
  return data.data as T;
}

function numericId(gid: string): string {
  return String(gid).split("/").pop() ?? gid;
}

function productAlias(handle: string): string {
  return "h" + handle.replace(/[^a-zA-Z0-9]/g, "_");
}

const CATEGORY_INDEX_TTL_MS = 30 * 60_000;
let categoryIndexCache: { at: number; data: Map<string, Category> } | null = null;

async function fetchCategoryIndex(): Promise<Map<string, Category>> {
  if (categoryIndexCache && Date.now() - categoryIndexCache.at < CATEGORY_INDEX_TTL_MS) return categoryIndexCache.data;

  const query = `{
    ${CATEGORY_COLLECTIONS.map(
      (c) => `${productAlias(c.handle)}: collectionByHandle(handle: "${c.handle}") {
        products(first: 250) { edges { node { id } } }
      }`
    ).join("\n")}
  }`;

  const data = await shopifyGql<Record<string, { products: { edges: { node: { id: string } }[] } } | null>>(query);

  const index = new Map<string, Category>();
  for (const c of CATEGORY_COLLECTIONS) {
    const col = data[productAlias(c.handle)];
    for (const { node } of col?.products?.edges ?? []) {
      const id = numericId(node.id);
      if (index.has(id) && index.get(id) !== c.category) index.delete(id);
      else index.set(id, c.category);
    }
  }

  categoryIndexCache = { at: Date.now(), data: index };
  return index;
}

// Classifies an order by its line items' Shopify product IDs. Returns every
// distinct category found among the items (may be more than one, or empty
// when nothing classifies) — the pairing row excludes all of these.
export async function classifyOrderCategories(productIds: string[]): Promise<Category[]> {
  if (productIds.length === 0) return [];
  const index = await fetchCategoryIndex();
  const categories = new Set<Category>();
  for (const id of productIds) {
    const cat = index.get(id);
    if (cat) categories.add(cat);
  }
  return [...categories];
}

const PRODUCTS_CACHE_TTL_MS = 30 * 60_000;
const productsCache = new Map<string, { at: number; data: StorefrontProduct[] }>();

async function fetchCollectionProducts(handle: string, limit: number): Promise<StorefrontProduct[]> {
  const cacheKey = `${handle}:${limit}`;
  const cached = productsCache.get(cacheKey);
  if (cached && Date.now() - cached.at < PRODUCTS_CACHE_TTL_MS) return cached.data;

  const query = `{
    collectionByHandle(handle: "${handle}") {
      products(first: ${limit}) {
        edges { node {
          id title handle
          images(first: 1) { edges { node { url } } }
          priceRangeV2 { minVariantPrice { amount currencyCode } }
          variants(first: 2) { edges { node { id } } }
        } }
      }
    }
  }`;
  const data = await shopifyGql<{
    collectionByHandle: {
      products: {
        edges: {
          node: {
            id: string;
            title: string;
            handle: string;
            images: { edges: { node: { url: string } }[] };
            priceRangeV2: { minVariantPrice: { amount: string; currencyCode: string } } | null;
            variants: { edges: { node: { id: string } }[] };
          };
        }[];
      };
    } | null;
  }>(query);

  const products: StorefrontProduct[] = (data.collectionByHandle?.products?.edges ?? []).map(({ node: p }) => {
    const variantEdges = p.variants?.edges ?? [];
    const singleVariantId = variantEdges.length === 1 ? numericId(variantEdges[0].node.id) : null;
    return {
      id: numericId(p.id),
      title: p.title,
      handle: p.handle,
      imageUrl: p.images?.edges?.[0]?.node?.url ?? null,
      price: p.priceRangeV2?.minVariantPrice?.amount ?? null,
      currency: p.priceRangeV2?.minVariantPrice?.currencyCode ?? null,
      variantId: singleVariantId,
    };
  });

  productsCache.set(cacheKey, { at: Date.now(), data: products });
  return products;
}

const PAIRING_TARGET_COUNT = 8;

export interface PairingResult {
  title: string;
  products: StorefrontProduct[];
}

// Shows a mix from every category EXCEPT the one(s) just purchased — never
// the same category, never the exact purchased product(s). When no category
// could be determined (or the order somehow spans every category), falls
// back to a mix across all categories (there's no separate "Best Sellers"
// collection for Towish today), still excluding the purchased product IDs.
export async function fetchPairing(
  purchasedCategories: Category[],
  excludeProductIds: string[] = [],
  excludeTitles: string[] = []
): Promise<PairingResult> {
  const excludeIdSet = new Set(excludeProductIds);
  const excludeTitleSet = new Set(excludeTitles.map((t) => t.trim().toLowerCase()));
  const remaining = ALL_CATEGORIES.filter((c) => !purchasedCategories.includes(c));
  const categories = remaining.length > 0 ? remaining : ALL_CATEGORIES;

  // A product can be cross-listed into a collection outside its real
  // category — re-check every candidate against the same category index
  // used to classify the purchased items so a cross-listing can't leak the
  // excluded category back in.
  const categoryIndex = await fetchCategoryIndex();

  const perCollection = Math.ceil((PAIRING_TARGET_COUNT * 1.5) / categories.length) + 2;
  const lists = await Promise.all(categories.map((c) => fetchCollectionProducts(CATEGORY_HANDLE[c], perCollection)));
  const filtered = lists.map((l, i) =>
    l.filter(
      (p) =>
        !excludeIdSet.has(p.id) &&
        !excludeTitleSet.has(p.title.trim().toLowerCase()) &&
        categoryIndex.get(p.id) === categories[i]
    )
  );

  const merged: StorefrontProduct[] = [];
  for (let i = 0; merged.length < PAIRING_TARGET_COUNT && filtered.some((l) => l[i]); i++) {
    for (const l of filtered) {
      if (l[i]) merged.push(l[i]);
      if (merged.length >= PAIRING_TARGET_COUNT) break;
    }
  }

  return { title: "Pair It With", products: merged };
}
