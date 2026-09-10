// No callers currently thread a brand through here (dead code, unreferenced) —
// mainDb preserves prior unfiltered-by-brand behaviour.
import { mainDb as db } from "./db";

export type ProductVariant = "single" | "pack2";

export interface PriceEntry {
  prepaid: number;
  cod: number;
}

/**
 * Returns the price for a product on a given date by finding the latest
 * effectiveFrom row that is <= the target date.
 */
export async function getPriceForDate(
  productType: string,
  variant: ProductVariant,
  date: string // YYYY-MM-DD
): Promise<PriceEntry | null> {
  const row = await (db as any).productPriceHistory.findFirst({
    where: {
      productType,
      variant,
      effectiveFrom: { lte: date },
    },
    orderBy: { effectiveFrom: "desc" },
  });
  if (!row) return null;
  return { prepaid: row.prepaid, cod: row.cod };
}

/** Returns the current (latest) price for each product/variant. */
export async function getCurrentPrices(): Promise<
  Record<string, Record<ProductVariant, PriceEntry | null>>
> {
  const rows: Array<{
    productType: string;
    variant: string;
    prepaid: number;
    cod: number;
    effectiveFrom: string;
  }> = await (db as any).productPriceHistory.findMany({
    orderBy: { effectiveFrom: "desc" },
  });

  const result: Record<string, Record<string, PriceEntry | null>> = {};
  for (const row of rows) {
    if (!result[row.productType]) {
      result[row.productType] = {};
    }
    // First encountered per productType+variant is the latest (desc order)
    if (!result[row.productType][row.variant]) {
      result[row.productType][row.variant] = { prepaid: row.prepaid, cod: row.cod };
    }
  }
  return result as Record<string, Record<ProductVariant, PriceEntry | null>>;
}
