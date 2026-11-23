import { NextResponse } from "next/server";
import { mainDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import { isShopifyConfigured } from "@/lib/shopify";
import { isShipmozoConfigured } from "@/app/api/shipmozo/client";
import { isMetaConfigured } from "@/lib/meta";
import { isLegacyStoreId } from "@/lib/stores";
import { connectionState } from "@/lib/integrations";

async function getDbToken(key: string): Promise<string | null> {
  try {
    const row = await mainDb.setting.findUnique({ where: { key } });
    return row?.value ?? null;
  } catch {
    return null;
  }
}

export async function GET() {
  const brand = await getActiveBrand();

  const shopify =
    isShopifyConfigured(brand) ||
    !!(brand === "towish" && (process.env.SHOPIFY_ACCESS_TOKEN || (await getDbToken("shopify_access_token"))));
  const meta = await isMetaConfigured(brand);
  const shipmozo = await isShipmozoConfigured(brand);

  // Signup stores: is the platform picked at signup (Shopify, WooCommerce...)
  // connected. Legacy stores are Shopify.
  const store = isLegacyStoreId(brand) ? shopify : (await connectionState(brand)).store;

  return NextResponse.json({ shopify, store, meta, shipmozo });
}
