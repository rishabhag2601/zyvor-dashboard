import { getAdminContext } from "@/lib/shopify";
import { VOICE_AGENT_BRAND } from "./orders";

export interface VoiceAgentProduct {
  title: string;
  price: number | null;
  url: string;
  inStock: number;
}

interface ProductNode {
  title: string;
  handle: string;
  totalInventory: number;
  variants: { edges: { node: { price: string } }[] };
}

// Live Shopify catalog search for the product-search voice-agent tool —
// deliberately NOT reusing lib/shopify.ts's fetchShopifyProducts (that pages
// through the FULL catalog with no search/stock filter, built for the
// Settings > Product Costs list). Zyvor's catalog is small enough (~93
// products per CLAUDE.md) that a single first:250 page covers it without
// pagination, matching the "fast" requirement for a mid-call tool.
export async function searchInStockProducts(query: string, limit = 5): Promise<VoiceAgentProduct[]> {
  const ctx = await getAdminContext(VOICE_AGENT_BRAND);
  if (!ctx) return [];

  const gql = `{
    products(first: 250, query: "status:active") {
      edges { node {
        title handle totalInventory
        variants(first: 1) { edges { node { price } } }
      } }
    }
  }`;

  const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
    body: JSON.stringify({ query: gql }),
  });
  if (!res.ok) return [];
  const data: { data?: { products?: { edges: { node: ProductNode }[] } } } = await res.json();
  const nodes = (data.data?.products?.edges ?? []).map((e) => e.node);

  const q = query.trim().toLowerCase();
  const inStock = nodes.filter((n) => n.totalInventory > 0);
  const matched = q ? inStock.filter((n) => n.title.toLowerCase().includes(q)) : inStock;

  // Relevance: title starting with the query ranks above a mid-title match.
  matched.sort((a, b) => {
    const aStarts = a.title.toLowerCase().startsWith(q) ? 0 : 1;
    const bStarts = b.title.toLowerCase().startsWith(q) ? 0 : 1;
    return aStarts - bStarts;
  });

  const domain = "zyvor.fashion"; // storefront domain (lib/stores.ts STORES.zyvor.domain), distinct from ctx.domain (the .myshopify.com admin API host)
  return matched.slice(0, limit).map((n) => ({
    title: n.title,
    price: n.variants.edges[0] ? parseFloat(n.variants.edges[0].node.price) : null,
    url: `https://${domain}/products/${n.handle}`,
    inStock: n.totalInventory,
  }));
}

// send-product-link accepts product_id as an alternative to product_url —
// resolves the numeric id (as shown in the dashboard/Shopify admin) to its
// storefront handle/URL.
export async function resolveProductUrl(productId: string): Promise<string | null> {
  const ctx = await getAdminContext(VOICE_AGENT_BRAND);
  if (!ctx) return null;
  const gid = productId.startsWith("gid://") ? productId : `gid://shopify/Product/${productId}`;
  const gql = `{ product(id: "${gid}") { handle } }`;
  const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
    body: JSON.stringify({ query: gql }),
  });
  if (!res.ok) return null;
  const data: { data?: { product?: { handle: string } | null } } = await res.json();
  const handle = data.data?.product?.handle;
  return handle ? `https://zyvor.fashion/products/${handle}` : null;
}
