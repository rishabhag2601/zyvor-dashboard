#!/usr/bin/env node
// Adds a `brand` column (default 'towish') to every table that predates
// multi-store support, and rebuilds the ProductPriceHistory unique index to
// include brand. Idempotent — safe to re-run.
//
//   node scripts/migrate-multistore-brand.mjs
import { createClient } from "@libsql/client";
import path from "node:path";

const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
const db = createClient({ url: `file:${dbPath}` });

const TABLES = ["Order", "Expense", "BankEntry", "Shipment", "ChatMessage", "ProductPriceHistory"];

async function hasColumn(table, column) {
  const res = await db.execute(`PRAGMA table_info("${table}")`);
  return res.rows.some((r) => r.name === column);
}

for (const table of TABLES) {
  if (await hasColumn(table, "brand")) {
    console.log(`= ${table}.brand already exists`);
    continue;
  }
  await db.execute(`ALTER TABLE "${table}" ADD COLUMN "brand" TEXT NOT NULL DEFAULT 'towish'`);
  console.log(`+ added ${table}.brand (default 'towish')`);
}

// Rebuild ProductPriceHistory unique index to include brand
const idx = await db.execute(`PRAGMA index_list("ProductPriceHistory")`);
const oldIdx = idx.rows.find((r) => String(r.name).includes("productType_variant_effectiveFrom") && !String(r.name).includes("brand"));
if (oldIdx) {
  await db.execute(`DROP INDEX "${oldIdx.name}"`);
  console.log(`- dropped index ${oldIdx.name}`);
}
const newIdxName = "ProductPriceHistory_brand_productType_variant_effectiveFrom_key";
if (!idx.rows.some((r) => r.name === newIdxName)) {
  await db.execute(
    `CREATE UNIQUE INDEX IF NOT EXISTS "${newIdxName}"
     ON "ProductPriceHistory"("brand", "productType", "variant", "effectiveFrom")`
  );
  console.log(`+ created index ${newIdxName}`);
}

console.log("done");
