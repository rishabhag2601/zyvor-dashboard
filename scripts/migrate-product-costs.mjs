#!/usr/bin/env node
// Creates the ProductCost table (per-store, per-product cost config used by
// P&L and dashboard). Idempotent.
//   node scripts/migrate-product-costs.mjs
import { createClient } from "@libsql/client";
import path from "node:path";

const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
const db = createClient({ url: `file:${dbPath}` });

await db.execute(`CREATE TABLE IF NOT EXISTS "ProductCost" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "product" REAL NOT NULL DEFAULT 0,
  "transport" REAL NOT NULL DEFAULT 0,
  "packaging" REAL NOT NULL DEFAULT 0,
  "shipping" REAL NOT NULL DEFAULT 0,
  "transactionFee" REAL NOT NULL DEFAULT 0,
  "updatedAt" DATETIME NOT NULL
)`);
await db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS "ProductCost_brand_productId_key"
  ON "ProductCost"("brand", "productId")`);

console.log("ProductCost table ready");
