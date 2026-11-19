import type { StoreId } from "./stores";
import { revealSetting } from "./secretBox";
import { storeInfo } from "./stores";

// Per-store Shopify Admin API credentials, resolved from env:
//   {BRAND}_SHOPIFY_STORE / _SHOPIFY_ACCESS_TOKEN / _SHOPIFY_CLIENT_ID / _SHOPIFY_CLIENT_SECRET
// Towish keeps its legacy un-prefixed fallbacks.
interface StoreCfg {
  domain: string;
  token?: string;        // static shpat_ token
  clientId?: string;     // client_credentials grant
  clientSecret?: string;
}

function storeCfg(brand: StoreId): StoreCfg {
  const p = brand.toUpperCase();
  const legacy = brand === "towish";
  return {
    // Signup stores: the domain given at signup (platform DB registry).
    domain: process.env[`${p}_SHOPIFY_STORE`] || (legacy ? process.env.SHOPIFY_STORE_DOMAIN : "") || storeInfo(brand)?.shopifyDomain || "",
    token: process.env[`${p}_SHOPIFY_ACCESS_TOKEN`] || (legacy ? process.env.SHOPIFY_ACCESS_TOKEN : "") || "",
    clientId: process.env[`${p}_SHOPIFY_CLIENT_ID`] || (legacy ? process.env.SHOPIFY_CLIENT_ID : "") || "",
    clientSecret: process.env[`${p}_SHOPIFY_CLIENT_SECRET`] || (legacy ? process.env.SHOPIFY_CLIENT_SECRET : "") || "",
  };
}

// Tokens minted via the client_credentials grant expire in ~24h — cache per domain.
const tokenCache = new Map<string, { token: string; expires: number }>();

async function mintToken(cfg: StoreCfg): Promise<string | null> {
  if (!cfg.clientId || !cfg.clientSecret) return null;
  try {
    const res = await fetch(`https://${cfg.domain}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.access_token) return null;
    const expiresInMs = (data.expires_in ? Number(data.expires_in) : 86400) * 1000;
    tokenCache.set(cfg.domain, { token: data.access_token, expires: Date.now() + expiresInMs });
    return data.access_token;
  } catch {
    return null;
  }
}

export interface ShopifyOrder {
  id: string;
  name: string;
  createdAt: string;
  customerName: string;
  phone?: string | null;
  email?: string | null;
  totalPrice: number;
  financialStatus: string;
  fulfillmentStatus: string;
  lineItemCount: number;
  lineItems: { title: string; quantity: number; productId?: string; sku?: string }[];
  shipmentStatus?: string | null;
}

export function isShopifyConfigured(brand: StoreId = "towish"): boolean {
  return !!storeCfg(brand).domain;
}

// Exposes the domain+token pair other modules (Inventory) need for their own
// direct REST/GraphQL calls, without duplicating the client_credentials mint
// logic above.
export async function getAdminContext(brand: StoreId): Promise<{ domain: string; token: string } | null> {
  const cfg = storeCfg(brand);
  if (!cfg.domain) return null;
  const token = await resolveToken(cfg, brand);
  if (!token) return null;
  return { domain: cfg.domain, token };
}

async function resolveToken(cfg: StoreCfg, brand: StoreId): Promise<string | null> {
  // Auto-refresh path: client_credentials grant, cached until ~60s before expiry.
  if (cfg.clientId && cfg.clientSecret && cfg.domain) {
    const cached = tokenCache.get(cfg.domain);
    if (cached && cached.expires > Date.now() + 60_000) return cached.token;
    const minted = await mintToken(cfg);
    if (minted) return minted;
    // grant failed — fall through to static/DB token as a last resort
  }
  if (cfg.token) return cfg.token;
  // DB fallback for any brand — towish uses legacy un-prefixed key; others use brand-prefixed.
  try {
    const { mainDb: db } = await import("./db");
    const key = brand === "towish" ? "shopify_access_token" : `${brand}:shopify_access_token`;
    const row = await db.setting.findUnique({ where: { key } });
    return revealSetting(row?.value);
  } catch (err) {
    if (err instanceof Error && /authenticate|PLATFORM_ENCRYPTION_KEY/.test(err.message)) throw err; // sealed value, wrong key
    return null;
  }
}

function parseNode(e: Record<string, unknown>): ShopifyOrder {
  const node = e.node as Record<string, unknown>;
  const customer = node.customer as Record<string, string> | null;
  const lineItems = (node.lineItems as { edges: { node: { title: string; quantity: number } }[] }).edges;
  return {
    id: node.id as string,
    name: node.name as string,
    createdAt: node.createdAt as string,
    customerName: customer
      ? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim()
      : "Guest",
    // Same fallback order scripts/sync-zyvor.mjs's own Stage 1 uses (order-level
    // field first, customer as fallback) — this route is a separate parallel
    // fetch path (Today tab's "Sync Live Data") that never mapped phone/email
    // at all until 2026-09-16, so a brand-new order this route touches before
    // the cron does would otherwise get created with a permanently-blank
    // mobile number until the cron's own next pass happened to fix it.
    // shippingAddress.phone is a real 3rd source, distinct from the
    // top-level order/customer contact phone — confirmed live 2026-09-16,
    // some checkout flows only ever populate the delivery address's phone.
    phone: (node.phone as string | undefined) || customer?.phone || (node.shippingAddress as { phone?: string } | null)?.phone || null,
    email: (node.email as string | undefined) || customer?.email || null,
    totalPrice: parseFloat(
      (node.totalPriceSet as { shopMoney: { amount: string } }).shopMoney.amount
    ),
    financialStatus: node.displayFinancialStatus as string,
    fulfillmentStatus: node.displayFulfillmentStatus as string,
    lineItemCount: lineItems.reduce((s: number, li: { node: { quantity: number } }) => s + li.node.quantity, 0),
    lineItems: lineItems.map((li: { node: { title: string; quantity: number } }) => ({
      title: li.node.title,
      quantity: li.node.quantity,
    })),
  };
}

export interface ShopifyProduct {
  id: string;    // numeric part of the gid
  title: string;
  status: string;
  price: number | null; // first variant price
  createdAt: string | null; // when the product was added in Shopify (Analytics uses it as the launch date)
  imageUrl: string | null;  // featured image, small (Analytics thumbnails)
  handle?: string;          // URL handle, zyvor.fashion/products/<handle>
}

// Active product catalog for a store — used by Settings to configure per-product costs.
export async function fetchShopifyProducts(brand: StoreId): Promise<ShopifyProduct[] | null> {
  const cfg = storeCfg(brand);
  if (!cfg.domain) return null;
  const token = await resolveToken(cfg, brand);
  if (!token) return null;

  const products: ShopifyProduct[] = [];
  let cursor: string | null = null;
  try {
    do {
      const afterClause: string = cursor ? `, after: "${cursor}"` : "";
      const gql = `{
        products(first: 100${afterClause}) {
          pageInfo { hasNextPage endCursor }
          edges { node {
            id title status createdAt handle
            featuredImage { url(transform: { maxWidth: 160, maxHeight: 160 }) }
            variants(first: 1) { edges { node { price } } }
          } }
        }
      }`;
      const res = await fetch(`https://${cfg.domain}/admin/api/2024-01/graphql.json`, {
        method: "POST",
        headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
        body: JSON.stringify({ query: gql }),
      });
      const data: {
        data?: { products?: {
          pageInfo: { hasNextPage: boolean; endCursor: string };
          edges: { node: { id: string; title: string; status: string; createdAt?: string; handle?: string; featuredImage?: { url?: string } | null; variants: { edges: { node: { price: string } }[] } } }[];
        } };
      } = await res.json();
      const p = data?.data?.products;
      for (const { node } of p?.edges ?? []) {
        products.push({
          id: node.id.split("/").pop() ?? node.id,
          title: node.title,
          status: node.status,
          price: node.variants.edges[0] ? parseFloat(node.variants.edges[0].node.price) : null,
          createdAt: node.createdAt ?? null,
          imageUrl: node.featuredImage?.url ?? null,
          handle: node.handle,
        });
      }
      cursor = p?.pageInfo?.hasNextPage ? p.pageInfo.endCursor : null;
    } while (cursor);
    return products;
  } catch {
    return null;
  }
}

export async function fetchShopifyOrders(brand: StoreId = "towish", days = 90): Promise<ShopifyOrder[] | null> {
  const cfg = storeCfg(brand);
  if (!cfg.domain) return null;
  const token = await resolveToken(cfg, brand);
  if (!token) return null;

  const since = new Date(Date.now() - days * 86400000).toISOString();
  const allOrders: ShopifyOrder[] = [];
  let cursor: string | null = null;

  try {
    do {
      const afterClause: string = cursor ? `, after: "${cursor}"` : "";
      const gql: string = `{
        orders(first: 250, query: "created_at:>${since}"${afterClause}) {
          pageInfo { hasNextPage endCursor }
          edges {
            node {
              id name createdAt phone email
              totalPriceSet { shopMoney { amount } }
              displayFinancialStatus
              displayFulfillmentStatus
              customer { firstName lastName phone email }
              shippingAddress { phone }
              lineItems(first: 10) {
                edges { node { title quantity } }
              }
            }
          }
        }
      }`;

      const res: Response = await fetch(
        `https://${cfg.domain}/admin/api/2024-01/graphql.json`,
        {
          method: "POST",
          headers: {
            "X-Shopify-Access-Token": token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ query: gql }),
          next: { revalidate: 300 },
        }
      );

      const data: { data?: { orders?: { edges: Record<string, unknown>[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } } = await res.json();
      const ordersData = data?.data?.orders;
      const edges = ordersData?.edges ?? [];
      allOrders.push(...edges.map(parseNode));

      cursor = ordersData?.pageInfo?.hasNextPage ? ordersData.pageInfo.endCursor : null;
    } while (cursor);

    return allOrders;
  } catch {
    return null;
  }
}

export interface SalesAnalytics {
  grossSales: number;  // pre-discount, pre-tax, pre-return — Shopify's "Gross sales"
  discounts: number;   // negative
  returns: number;     // negative — cancellations/refunds/returns combined ("sales reversals")
  netSales: number;    // grossSales + discounts + returns, ex-tax
  taxes: number;
  totalSales: number;  // netSales + taxes
}

// Shopify's own Analytics numbers (ShopifyQL `FROM sales`) — the authoritative source
// for Gross Sales/Discounts/Returns/Net Sales/Taxes, matching exactly what the merchant
// sees in Shopify Analytics. Used instead of re-deriving these from synced Order rows,
// which only store the tax-inclusive order total (no per-line-item price, no discount/
// return breakdown) and can't reproduce Shopify's definitions precisely.
export async function fetchSalesAnalytics(brand: StoreId, since: string, until: string): Promise<SalesAnalytics | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return null;
  const cfg = storeCfg(brand);
  if (!cfg.domain) return null;
  const token = await resolveToken(cfg, brand);
  if (!token) return null;

  const gql = `{ shopifyqlQuery(query: "FROM sales SHOW gross_sales, discounts, returns, net_sales, taxes, total_sales SINCE ${since} UNTIL ${until}") { __typename ... on ShopifyqlQueryResponse { tableData { rows } } } }`;
  try {
    const res = await fetch(`https://${cfg.domain}/admin/api/2024-01/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql }),
    });
    const data: { data?: { shopifyqlQuery?: { tableData?: { rows?: Record<string, string>[] } } } } = await res.json();
    const row = data?.data?.shopifyqlQuery?.tableData?.rows?.[0];
    if (!row) return null;
    const num = (v: string | undefined) => (v !== undefined ? parseFloat(v) || 0 : 0);
    return {
      grossSales: num(row.gross_sales),
      discounts: num(row.discounts),
      returns: num(row.returns),
      netSales: num(row.net_sales),
      taxes: num(row.taxes),
      totalSales: num(row.total_sales),
    };
  } catch {
    return null;
  }
}

// Same Shopify Analytics figures, one row per day (shop timezone), for charts
// that must add up to the P&L statement (Analytics → Sales, Profit & RTO).
// Days with no sales are absent from Shopify's reply; callers treat them as 0.
export async function fetchDailySalesAnalytics(brand: StoreId, since: string, until: string): Promise<Record<string, SalesAnalytics> | null> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !/^\d{4}-\d{2}-\d{2}$/.test(until)) return null;
  const cfg = storeCfg(brand);
  if (!cfg.domain) return null;
  const token = await resolveToken(cfg, brand);
  if (!token) return null;

  const gql = `{ shopifyqlQuery(query: "FROM sales SHOW gross_sales, discounts, returns, net_sales, taxes, total_sales GROUP BY day SINCE ${since} UNTIL ${until} ORDER BY day") { __typename ... on ShopifyqlQueryResponse { tableData { rows } } } }`;
  try {
    const res = await fetch(`https://${cfg.domain}/admin/api/2024-01/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql }),
    });
    const data: { data?: { shopifyqlQuery?: { tableData?: { rows?: Record<string, string>[] } } } } = await res.json();
    const rows = data?.data?.shopifyqlQuery?.tableData?.rows;
    if (!Array.isArray(rows)) return null;
    const num = (v: string | undefined) => (v !== undefined ? parseFloat(v) || 0 : 0);
    const out: Record<string, SalesAnalytics> = {};
    for (const row of rows) {
      const day = String(row.day ?? "").slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      out[day] = {
        grossSales: num(row.gross_sales),
        discounts: num(row.discounts),
        returns: num(row.returns),
        netSales: num(row.net_sales),
        taxes: num(row.taxes),
        totalSales: num(row.total_sales),
      };
    }
    return out;
  } catch {
    return null;
  }
}
