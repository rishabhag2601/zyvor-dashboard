#!/usr/bin/env node
// Adds OrderComment table for per-order call-center notes. Applied to both DB
// files (dev.db, zyvor.db) since they share one Prisma schema. Idempotent.
//   node scripts/migrate-order-comments.mjs
import { createClient } from "@libsql/client";
import path from "node:path";

async function migrate(dbPath) {
  const db = createClient({ url: `file:${dbPath}` });
  await db.execute(`CREATE TABLE IF NOT EXISTS "OrderComment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "comment" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT
  )`);
  await db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS "OrderComment_brand_orderName_key" ON "OrderComment"("brand","orderName")`);
  console.log(`  = ${dbPath}: OrderComment table ready`);
  db.close();
}

const root = process.cwd();
await migrate(path.join(root, "prisma", "dev.db"));
await migrate(path.join(root, "prisma", "zyvor.db"));
console.log("done");
