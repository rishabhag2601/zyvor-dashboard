import type { Brand } from "./claude";
import { getAdminContext } from "../shopify";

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

// Credentials come from lib/shopify.ts (same {BRAND}_SHOPIFY_* env vars,
// client_credentials grant first, then static token, then Setting). This file
// used to resolve them itself and sent every brand other than Towish to the
// Shukham store, Zyvor included.
async function adminContext(brand: Brand): Promise<{ store: string; token: string }> {
  const ctx = await getAdminContext(brand);
  if (!ctx) throw new Error(`Shopify credentials missing or rejected for brand "${brand}"`);
  return { store: ctx.domain, token: ctx.token };
}

// Split a data URL into the raw base64 payload Shopify's `attachment` field expects.
function toAttachment(url: string): { attachment: string } | { src: string } {
  const m = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/.exec(url);
  if (m) return { attachment: m[1] };
  return { src: url };
}

// Fetch all collection titles (custom + smart) from the brand's Shopify store.
export async function fetchCollections(brand: Brand): Promise<string[]> {
  const { store, token } = await adminContext(brand);
  const base = `https://${store}/admin/api/2024-01`;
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
  const { store, token } = await adminContext(brand);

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
