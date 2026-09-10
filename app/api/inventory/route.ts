import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";
import { fetchAllVariants, setVariantInventory } from "@/lib/inventoryShopify";
import { ensureAlertTemplates } from "@/lib/whatsapp/seed";

export interface InventoryRow {
  productId: string;
  productTitle: string;
  status: string;
  variantId: string;
  variantTitle: string;
  sku: string;
  inventoryItemId: string;
  quantity: number;
  alertSelected: boolean;
}

// GET /api/inventory — live Zyvor variant catalog merged with alert opt-in state.
export async function GET() {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ error: "Inventory module is Zyvor-only" }, { status: 403 });
  }
  const db = getDb(brand);
  await ensureAlertTemplates(brand);

  let variants;
  try {
    variants = await fetchAllVariants(brand);
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : "Shopify fetch failed" }, { status: 502 });
  }

  const alertRows = await db.inventoryAlertVariant.findMany({ where: { brand }, select: { variantId: true, selected: true } });
  const selectedIds = new Set(alertRows.filter((r) => r.selected).map((r) => r.variantId));

  const rows: InventoryRow[] = variants.map((v) => ({
    ...v,
    alertSelected: selectedIds.has(v.variantId),
  }));

  return NextResponse.json({ brand, products: rows });
}

// PUT /api/inventory — { inventoryItemId, variantId, quantity } — writes back
// to Shopify immediately. Only ok:true means saved; caller must not mark a
// row as saved on any other response.
export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ error: "Inventory module is Zyvor-only" }, { status: 403 });
  }
  const db = getDb(brand);
  const body = await req.json().catch(() => ({}));
  const { inventoryItemId, variantId, quantity } = body ?? {};

  if (!inventoryItemId || typeof quantity !== "number" || !Number.isFinite(quantity) || quantity < 0) {
    return NextResponse.json({ ok: false, error: "inventoryItemId and a non-negative quantity are required" }, { status: 400 });
  }

  const result = await setVariantInventory(brand, String(inventoryItemId), Math.floor(quantity));
  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error }, { status: 502 });
  }

  // Keep the hourly job's crossing-baseline correct after a manual edit — a
  // manual restock above 11 must not read as a fresh cross-down next hour.
  if (variantId) {
    await db.inventoryAlertVariant.updateMany({
      where: { brand, variantId: String(variantId) },
      data: { lastQty: Math.floor(quantity) },
    }).catch(() => {}); // best-effort — the Shopify write already succeeded, don't fail the request over this
  }

  return NextResponse.json({ ok: true });
}
