import { NextRequest, NextResponse } from "next/server";
import { getActiveBrand } from "@/lib/activeStore";
import { getDb } from "@/lib/db";

// PUT /api/inventory/alerts — upsert per-variant low-stock alert opt-in.
// Turning selected off resets alerted/lastQty so a later re-opt-in starts clean.
export async function PUT(req: NextRequest) {
  const brand = await getActiveBrand();
  if (brand !== "zyvor") {
    return NextResponse.json({ error: "Inventory module is Zyvor-only" }, { status: 403 });
  }
  const db = getDb(brand);
  const body = await req.json().catch(() => ({}));
  const { variantId, selected, productId, inventoryItemId, productTitle, variantTitle, sku } = body ?? {};

  if (!variantId || typeof selected !== "boolean") {
    return NextResponse.json({ ok: false, error: "variantId and selected are required" }, { status: 400 });
  }

  if (selected && (!productId || !inventoryItemId || !productTitle)) {
    return NextResponse.json({ ok: false, error: "productId, inventoryItemId, productTitle required to select a variant" }, { status: 400 });
  }

  await db.inventoryAlertVariant.upsert({
    where: { brand_variantId: { brand, variantId: String(variantId) } },
    update: selected
      ? { selected: true, productId: String(productId), inventoryItemId: String(inventoryItemId), productTitle, variantTitle: variantTitle ?? "", sku: sku ?? "" }
      : { selected: false, alerted: false, lastQty: null },
    create: {
      brand,
      variantId: String(variantId),
      productId: String(productId ?? ""),
      inventoryItemId: String(inventoryItemId ?? ""),
      productTitle: productTitle ?? "",
      variantTitle: variantTitle ?? "",
      sku: sku ?? "",
      selected,
    },
  });

  return NextResponse.json({ ok: true });
}
