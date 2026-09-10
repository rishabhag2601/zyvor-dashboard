// Run: node scripts/seed-product-prices.mjs
// Seeds ProductPriceHistory with historical and current prices.
// Safe to re-run — uses upsert on the unique (productType, variant, effectiveFrom) key.

import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbPath = process.env.DATABASE_PATH ?? path.join(__dirname, "..", "prisma", "dev.db");
const adapter = new PrismaLibSql({ url: `file:${dbPath}` });
const prisma = new PrismaClient({ adapter });

const PRICES = [
  // ── Historical prices (effective 2026-01-01) ──────────────────────────────
  { productType: "round_ottoman",  variant: "single", prepaid: 2349, cod: 2499, effectiveFrom: "2026-01-01" },
  { productType: "round_ottoman",  variant: "pack2",  prepaid: 4748, cod: 4998, effectiveFrom: "2026-01-01" },
  { productType: "cubical_pouf",   variant: "single", prepaid: 2849, cod: 2999, effectiveFrom: "2026-01-01" },
  { productType: "chopping_board", variant: "single", prepaid:  999, cod: 1199, effectiveFrom: "2026-01-01" },

  // ── New prices (effective 2026-06-30) ─────────────────────────────────────
  { productType: "round_ottoman",  variant: "single", prepaid: 2849, cod: 2999, effectiveFrom: "2026-06-30" },
  { productType: "round_ottoman",  variant: "pack2",  prepaid: 5699, cod: 5998, effectiveFrom: "2026-06-30" },
  { productType: "cubical_pouf",   variant: "single", prepaid: 4700, cod: 4999, effectiveFrom: "2026-06-30" },
  { productType: "cubical_pouf",   variant: "pack2",  prepaid: 9499, cod: 9998, effectiveFrom: "2026-06-30" },
  { productType: "chopping_board", variant: "single", prepaid:  999, cod: 1199, effectiveFrom: "2026-06-30" },
];

for (const row of PRICES) {
  await prisma.productPriceHistory.upsert({
    where: {
      productType_variant_effectiveFrom: {
        productType: row.productType,
        variant: row.variant,
        effectiveFrom: row.effectiveFrom,
      },
    },
    update: { prepaid: row.prepaid, cod: row.cod },
    create: row,
  });
  console.log(`✓ ${row.productType} / ${row.variant} @ ${row.effectiveFrom}: prepaid ${row.prepaid}, cod ${row.cod}`);
}

await prisma.$disconnect();
