// Zyvor Inventory module: per-variant read/write against Shopify. Reuses the
// same set-inventory mechanism as lib/content-automation/shopify.ts (REST
// inventory_levels/set.json) and the same token resolution as lib/shopify.ts.
import { mainDb } from "./db";
import { getAdminContext } from "./shopify";
import type { StoreId } from "./stores";

export interface InventoryVariant {
  productId: string;
  productTitle: string;
  status: string;
  variantId: string;
  variantTitle: string;
  sku: string;
  inventoryItemId: string;
  quantity: number;
}

const LOCATION_SETTING_KEY = (brand: StoreId) => `${brand}:shopify_location_id`;

// Zyvor has exactly one Shopify location (confirmed live 2026-08-30: "Basantpur",
// id 92573106369). Cache it once resolved; if a second location ever appears,
// fail loudly instead of silently picking one — see plan for why.
export async function resolveLocationId(brand: StoreId): Promise<string> {
  const cached = await mainDb.setting.findUnique({ where: { key: LOCATION_SETTING_KEY(brand) } });
  if (cached?.value) return cached.value;

  const ctx = await getAdminContext(brand);
  if (!ctx) throw new Error(`Shopify not configured for brand "${brand}"`);
  const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/locations.json`, {
    headers: { "X-Shopify-Access-Token": ctx.token },
  });
  const data = await res.json();
  const locations = (data?.locations ?? []) as { id: number; name: string }[];
  if (locations.length === 0) throw new Error("Shopify returned zero locations");
  if (locations.length > 1) {
    throw new Error(
      `Multiple Shopify locations found (${locations.map((l) => `${l.name}=${l.id}`).join(", ")}) — ` +
        `pick one and set Setting "${LOCATION_SETTING_KEY(brand)}" manually before Inventory can be used safely.`
    );
  }
  const id = String(locations[0].id);
  await mainDb.setting.upsert({
    where: { key: LOCATION_SETTING_KEY(brand) },
    update: { value: id },
    create: { key: LOCATION_SETTING_KEY(brand), value: id },
  });
  return id;
}

// Full variant catalog, live from Shopify — no local cache/sync table, so
// edits are always made against real current quantities.
export async function fetchAllVariants(brand: StoreId): Promise<InventoryVariant[]> {
  const ctx = await getAdminContext(brand);
  if (!ctx) throw new Error(`Shopify not configured for brand "${brand}"`);

  const variants: InventoryVariant[] = [];
  let cursor: string | null = null;
  do {
    const afterClause: string = cursor ? `, after: "${cursor}"` : "";
    const gql = `{
      products(first: 100${afterClause}) {
        pageInfo { hasNextPage endCursor }
        edges { node {
          id title status
          variants(first: 100) {
            edges { node {
              id title sku inventoryQuantity
              inventoryItem { id }
            } }
          }
        } }
      }
    }`;
    const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql }),
    });
    const data = await res.json();
    if (data?.errors) throw new Error(`Shopify GraphQL error: ${JSON.stringify(data.errors)}`);
    const products = data?.data?.products;
    if (!products) throw new Error(`Shopify returned no products data: ${JSON.stringify(data).slice(0, 300)}`);

    for (const { node: p } of products.edges ?? []) {
      const productId = String(p.id).split("/").pop() ?? p.id;
      for (const { node: v } of p.variants?.edges ?? []) {
        variants.push({
          productId,
          productTitle: p.title,
          status: p.status,
          variantId: String(v.id).split("/").pop() ?? v.id,
          variantTitle: v.title,
          sku: v.sku ?? "",
          inventoryItemId: String(v.inventoryItem.id).split("/").pop() ?? v.inventoryItem.id,
          quantity: v.inventoryQuantity ?? 0,
        });
      }
    }
    cursor = products.pageInfo?.hasNextPage ? products.pageInfo.endCursor : null;
  } while (cursor);

  return variants;
}

export interface SetInventoryResult {
  ok: boolean;
  error?: string;
}

// The reused mechanism: REST inventory_levels/set.json, same shape as
// lib/content-automation/shopify.ts's pushProduct(). Never swallows a
// failure — caller must only treat ok:true as "saved."
export async function setVariantInventory(
  brand: StoreId,
  inventoryItemId: string,
  quantity: number
): Promise<SetInventoryResult> {
  const ctx = await getAdminContext(brand);
  if (!ctx) return { ok: false, error: `Shopify not configured for brand "${brand}"` };

  let locationId: string;
  try {
    locationId = await resolveLocationId(brand);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "failed to resolve location" };
  }

  try {
    const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/inventory_levels/set.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
      body: JSON.stringify({ inventory_item_id: Number(inventoryItemId), location_id: Number(locationId), available: quantity }),
    });
    const data = await res.json();
    if (!res.ok || data?.errors) {
      return { ok: false, error: data?.errors ? JSON.stringify(data.errors) : `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "network error" };
  }
}
