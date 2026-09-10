#!/usr/bin/env node
// Adds Order.tags column + OrderCall table for the COD-confirmation call-center
// workflow. Applied to both DB files (dev.db, zyvor.db) since they share one
// Prisma schema. Idempotent.
//   node scripts/migrate-cod-calls.mjs
import { createClient } from "@libsql/client";
import path from "node:path";

async function migrate(dbPath) {
  const db = createClient({ url: `file:${dbPath}` });

  const info = await db.execute(`PRAGMA table_info("Order")`);
  if (!info.rows.some((r) => r.name === "tags")) {
    await db.execute(`ALTER TABLE "Order" ADD COLUMN "tags" TEXT NOT NULL DEFAULT '[]'`);
    console.log(`  + ${dbPath}: Order.tags`);
  } else {
    console.log(`  = ${dbPath}: Order.tags already present`);
  }

  await db.execute(`CREATE TABLE IF NOT EXISTS "OrderCall" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "callNumber" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "calledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "calledBy" TEXT
  )`);
  await db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS "OrderCall_brand_orderName_callNumber_key" ON "OrderCall"("brand","orderName","callNumber")`);
  console.log(`  = ${dbPath}: OrderCall table ready`);

  db.close();
}

const root = process.cwd();
await migrate(path.join(root, "prisma", "dev.db"));
await migrate(path.join(root, "prisma", "zyvor.db"));
console.log("done");
