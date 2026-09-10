import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";

// GET /api/product-prices?date=YYYY-MM-DD  — all products for a specific date
// GET /api/product-prices                   — current (latest) prices for all products
export async function GET(req: Request) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const { searchParams } = new URL(req.url);
  const date = searchParams.get("date") ?? new Date().toISOString().slice(0, 10);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rows: Array<{
    productType: string;
    variant: string;
    prepaid: number;
    cod: number;
    effectiveFrom: string;
  }> = await (db as any).productPriceHistory.findMany({
    where: { brand, effectiveFrom: { lte: date } },
    orderBy: { effectiveFrom: "desc" },
  });

  // Keep only the latest entry per productType+variant
  const seen = new Set<string>();
  const prices: Record<string, Record<string, { prepaid: number; cod: number; effectiveFrom: string }>> = {};
  for (const row of rows) {
    const key = `${row.productType}__${row.variant}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!prices[row.productType]) prices[row.productType] = {};
    prices[row.productType][row.variant] = {
      prepaid: row.prepaid,
      cod: row.cod,
      effectiveFrom: row.effectiveFrom,
    };
  }

  return NextResponse.json({ date, prices });
}

// POST /api/product-prices — add a new price change
export async function POST(req: Request) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const { productType, variant = "single", prepaid, cod, effectiveFrom } = body;

  if (!productType || prepaid == null || cod == null || !effectiveFrom) {
    return NextResponse.json({ error: "Missing required fields: productType, prepaid, cod, effectiveFrom" }, { status: 400 });
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const row = await (db as any).productPriceHistory.upsert({
    where: {
      brand_productType_variant_effectiveFrom: { brand, productType, variant, effectiveFrom },
    },
    update: { prepaid, cod },
    create: { brand, productType, variant, prepaid, cod, effectiveFrom },
  });

  return NextResponse.json(row);
}
