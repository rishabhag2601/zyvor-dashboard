// Zyvor storefront collections/products for the public track.zyvor.fashion
// "Pair it with" upsell row (shown only after a successful track). Live
// Shopify data, no local table — mirrors lib/inventoryShopify.ts's "no
// cache/sync table" stance, but this data changes far less than inventory,
// so it's cached process-local (Map+TTL, same pattern as
// app/api/shipmozo/ndr.ts) instead of fetched on every request.
import { getAdminContext } from "./shopify";

const BRAND = "zyvor" as const;
const API_VERSION = "2024-01";

export type Category = "ring" | "bracelet" | "chain_necklace" | "pendant";

const ALL_CATEGORIES: Category[] = ["ring", "bracelet", "chain_necklace", "pendant"];

// The 4 collections a product can be classified into for pairing purposes,
// and the collection each category's products live in.
const CATEGORY_COLLECTIONS: { category: Category; handle: string }[] = [
  { category: "ring", handle: "rings" },
  { category: "bracelet", handle: "bracelets" },
  { category: "chain_necklace", handle: "chains-necklaces" },
  { category: "pendant", handle: "pendants" },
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
  // exactly one variant — safe to add straight to cart via Shopify's cart
  // permalink. Multi-variant products (e.g. sizes) get null here and the
  // storefront links to the product page instead so the customer can pick.
  variantId: string | null;
}

async function shopifyGql<T = unknown>(query: string): Promise<T> {
  const ctx = await getAdminContext(BRAND);
  if (!ctx) throw new Error("Shopify not configured for zyvor");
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

// ---- productId -> category index (for classifying an ordered line item), ~30 min cache ----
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
      // A product in two category collections at once can't be paired
      // unambiguously — leave it unclassified rather than guess.
      if (index.has(id) && index.get(id) !== c.category) index.delete(id);
      else index.set(id, c.category);
    }
  }

  categoryIndexCache = { at: Date.now(), data: index };
  return index;
}

// Classifies an order by its line items' Shopify product IDs. Returns every
// distinct category found among the items (may be more than one for a
// multi-category order, or empty when nothing classifies) — the pairing row
// excludes all of these, rather than requiring a single clean category.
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

// ---- Products for a collection (used for both the pairing row and as a
// building block), ~30 min cache per handle ----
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
    // variants(first: 2) returning exactly 1 edge means the product truly
    // has a single variant (Shopify always creates at least a "Default
    // Title" variant) — anything with 2 is multi-variant.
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
// the same category, never the exact purchased product(s), never pinned to
// a single "Best Sellers"-style collection. When no category could be
// determined (or the order somehow spans every category), falls back to a
// mix across all 4 categories, still excluding the purchased product IDs.
export async function fetchPairing(
  purchasedCategories: Category[],
  excludeProductIds: string[] = [],
  excludeTitles: string[] = []
): Promise<PairingResult> {
  const excludeIdSet = new Set(excludeProductIds);
  // Belt-and-suspenders: some older synced orders have no productId on their
  // line items at all, so the ID-based exclusion has nothing to key off —
  // matching by exact title still keeps the purchased item out of the mix.
  const excludeTitleSet = new Set(excludeTitles.map((t) => t.trim().toLowerCase()));
  const remaining = ALL_CATEGORIES.filter((c) => !purchasedCategories.includes(c));
  const categories = remaining.length > 0 ? remaining : ALL_CATEGORIES;

  // A product can be cross-listed into a collection outside its real
  // category (merchandising overlap — e.g. a chain also added to the Rings
  // collection). Trusting collectionByHandle alone can leak the excluded
  // category back in, so every candidate is re-checked against the same
  // category index used to classify the purchased items: it's only kept if
  // that index confirms it's unambiguously the category we pulled it for.
  const categoryIndex = await fetchCategoryIndex();

  // Fetch extra per collection so excluding the purchased product(s) still
  // leaves enough to hit the target count.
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

  // Round-robin interleave so a multi-category mix doesn't show all of one
  // collection before the next.
  const merged: StorefrontProduct[] = [];
  for (let i = 0; merged.length < PAIRING_TARGET_COUNT && filtered.some((l) => l[i]); i++) {
    for (const l of filtered) {
      if (l[i]) merged.push(l[i]);
      if (merged.length >= PAIRING_TARGET_COUNT) break;
    }
  }

  return { title: "Pair It With", products: merged };
}
