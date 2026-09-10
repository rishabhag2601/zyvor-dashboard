import type { Brand } from "./claude";

export interface PushPayload {
  brand: Brand;
  title: string;
  description_html: string;
  price: string;
  compare_at_price?: string;
  collection_name: string;
  image_urls: string[]; // data URLs (data:image/png;base64,...) or hosted https URLs
  quantity?: number; // inventory quantity to set (default 100)
}

export interface PushResult {
  success: boolean;
  product_id: number | string;
  product_url: string;
  images_added: number;
  collection_assigned: boolean;
  warning?: string;
}

interface BrandCfg {
  store: string;
  token?: string; // static Admin API access token (shpat_...)
  clientId?: string; // OAuth client id (API key) for client_credentials grant
  clientSecret?: string; // OAuth client secret (shpss_...)
}

function brandCfg(brand: Brand): BrandCfg {
  if (brand === "towish") {
    return {
      store: process.env.TOWISH_SHOPIFY_STORE || process.env.SHOPIFY_STORE_DOMAIN || "",
      token: process.env.TOWISH_SHOPIFY_ACCESS_TOKEN || process.env.SHOPIFY_ACCESS_TOKEN || "",
      clientId: process.env.TOWISH_SHOPIFY_CLIENT_ID || "",
      clientSecret: process.env.TOWISH_SHOPIFY_CLIENT_SECRET || "",
    };
  }
  return {
    store: process.env.SHUKHAM_SHOPIFY_STORE || "",
    token: process.env.SHUKHAM_SHOPIFY_ACCESS_TOKEN || "",
    clientId: process.env.SHUKHAM_SHOPIFY_CLIENT_ID || "",
    clientSecret: process.env.SHUKHAM_SHOPIFY_CLIENT_SECRET || "",
  };
}

// In-memory cache for tokens minted via the client_credentials grant (valid ~24h).
const tokenCache = new Map<string, { token: string; expires: number }>();

async function resolveToken(cfg: BrandCfg): Promise<string> {
  if (cfg.token) return cfg.token; // static shpat_ token wins
  if (!cfg.clientId || !cfg.clientSecret) {
    throw new Error("No Shopify token and no client_id/client_secret configured");
  }
  const cached = tokenCache.get(cfg.store);
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;

  const res = await fetch(`https://${cfg.store}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      grant_type: "client_credentials",
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(`client_credentials grant failed: ${JSON.stringify(data)}`);
  }
  const expiresInMs = (data.expires_in ? Number(data.expires_in) : 86400) * 1000;
  tokenCache.set(cfg.store, { token: data.access_token, expires: Date.now() + expiresInMs });
  return data.access_token;
}

// Split a data URL into the raw base64 payload Shopify's `attachment` field expects.
function toAttachment(url: string): { attachment: string } | { src: string } {
  const m = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/.exec(url);
  if (m) return { attachment: m[1] };
  return { src: url };
}

// Fetch all collection titles (custom + smart) from the brand's Shopify store.
export async function fetchCollections(brand: Brand): Promise<string[]> {
  const cfg = brandCfg(brand);
  if (!cfg.store) return [];
  const token = await resolveToken(cfg);
  const base = `https://${cfg.store}/admin/api/2024-01`;
  const headers = { "X-Shopify-Access-Token": token };
  const titles = new Set<string>();
  for (const path of ["custom_collections.json?limit=250", "smart_collections.json?limit=250"]) {
    try {
      const res = await fetch(`${base}/${path}`, { headers });
      const data = await res.json();
      const arr = data.custom_collections || data.smart_collections || [];
      for (const c of arr) if (c?.title) titles.add(c.title);
    } catch (err) {
      console.error("[content-automation]", new Date().toISOString(), "fetchCollections:", (err as Error).message);
    }
  }
  return [...titles].sort((a, b) => a.localeCompare(b));
}

export async function pushProduct(payload: PushPayload): Promise<PushResult> {
  const { brand, title, description_html, price, compare_at_price, collection_name, image_urls, quantity = 100 } = payload;
  const cfg = brandCfg(brand);
  if (!cfg.store) {
    throw new Error(`Shopify store domain missing for brand "${brand}"`);
  }
  const token = await resolveToken(cfg);
  const store = cfg.store;

  const base = `https://${store}/admin/api/2024-01`;
  const headers = {
    "X-Shopify-Access-Token": token,
    "Content-Type": "application/json",
  };

  // Step 1: Create product as DRAFT
  const createRes = await fetch(`${base}/products.json`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      product: {
        title,
        body_html: description_html,
        status: "active",
        published: true,
        variants: [{ price, compare_at_price: compare_at_price || null, inventory_management: null }],
      },
    }),
  });
  const createData = await createRes.json();
  if (!createRes.ok || !createData.product) {
    throw new Error(`Shopify product create failed: ${JSON.stringify(createData)}`);
  }
  const productId = createData.product.id as number;
  const inventoryItemId = createData.product.variants?.[0]?.inventory_item_id as number | undefined;

  // Step 2: Set inventory level (get primary location, then set quantity)
  if (inventoryItemId) {
    try {
      const locRes = await fetch(`${base}/locations.json?limit=1`, { headers });
      const locData = await locRes.json();
      const locationId = locData.locations?.[0]?.id as number | undefined;
      if (locationId) {
        await fetch(`${base}/inventory_levels/set.json`, {
          method: "POST",
          headers,
          body: JSON.stringify({ inventory_item_id: inventoryItemId, location_id: locationId, available: quantity }),
        });
      }
    } catch (err) {
      console.error("[content-automation]", new Date().toISOString(), "inventory set error:", (err as Error).message);
    }
  }

  // Step 3: Upload images (base64 attachment for generated images, src for hosted URLs)
  let imagesAdded = 0;
  for (const url of image_urls) {
    if (!url) continue;
    try {
      const imgRes = await fetch(`${base}/products/${productId}/images.json`, {
        method: "POST",
        headers,
        body: JSON.stringify({ image: toAttachment(url) }),
      });
      if (imgRes.ok) imagesAdded++;
      else console.error("[content-automation]", new Date().toISOString(), "image upload non-ok:", await imgRes.text());
    } catch (err) {
      console.error("[content-automation]", new Date().toISOString(), "image upload error:", (err as Error).message);
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  // Step 4: Find collection by title and add product to it
  let collectionAssigned = false;
  let warning: string | undefined;
  try {
    const collRes = await fetch(
      `${base}/custom_collections.json?title=${encodeURIComponent(collection_name)}`,
      { headers }
    );
    const collData = await collRes.json();
    const collection = collData.custom_collections?.[0];
    if (collection) {
      const collectRes = await fetch(`${base}/collects.json`, {
        method: "POST",
        headers,
        body: JSON.stringify({ collect: { product_id: productId, collection_id: collection.id } }),
      });
      collectionAssigned = collectRes.ok;
    } else {
      warning = `Collection "${collection_name}" not found — product created without collection assignment.`;
    }
  } catch (err) {
    warning = `Collection lookup failed: ${(err as Error).message}`;
  }

  const adminUrl = `https://${store.replace(".myshopify.com", "")}.myshopify.com/admin/products/${productId}`;
  return {
    success: true,
    product_id: productId,
    product_url: adminUrl,
    images_added: imagesAdded,
    collection_assigned: collectionAssigned,
    warning,
  };
}
