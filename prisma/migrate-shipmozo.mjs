// One-off migration: repurpose Shipment for Shipmozo (nullable bigshipOrderId +
// new columns) and add Warehouse. Rebuilds Shipment to preserve all rows.
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import path from "node:path";

const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
const db = new PrismaClient({ adapter: new PrismaLibSql({ url: `file:${dbPath}` }) });

const run = (sql) => db.$executeRawUnsafe(sql);

const before = await db.shipment.count();
console.log("rows before:", before);

// Already migrated? (orderId column present)
const cols = await db.$queryRawUnsafe("PRAGMA table_info(Shipment)");
if (cols.some((c) => c.name === "orderId")) {
  console.log("already migrated — skipping rebuild");
} else {
  await run("PRAGMA foreign_keys=OFF");
  await run(`CREATE TABLE "Shipment_new" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "provider" TEXT NOT NULL DEFAULT 'shipmozo',
    "shopifyOrderName" TEXT,
    "bigshipOrderId" TEXT,
    "orderId" TEXT,
    "referenceId" TEXT,
    "awbNumber" TEXT,
    "lrNumber" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "courier" TEXT,
    "courierId" TEXT,
    "paymentType" TEXT,
    "codAmount" REAL,
    "shippingCost" REAL,
    "warehouseId" TEXT,
    "pickupScheduled" BOOLEAN NOT NULL DEFAULT false,
    "orderDate" DATETIME,
    "expectedDelivery" DATETIME,
    "statusUpdatedAt" DATETIME,
    "lastSynced" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
  )`);
  // Copy legacy rows, tagging them as bigship.
  await run(`INSERT INTO "Shipment_new"
    ("id","brand","provider","shopifyOrderName","bigshipOrderId","awbNumber","status","courier","shippingCost","orderDate","statusUpdatedAt","lastSynced","createdAt","updatedAt")
    SELECT "id","brand",'bigship',"shopifyOrderName","bigshipOrderId","awbNumber","status","courier","shippingCost","orderDate","statusUpdatedAt","lastSynced","createdAt","updatedAt"
    FROM "Shipment"`);
  await run(`DROP TABLE "Shipment"`);
  await run(`ALTER TABLE "Shipment_new" RENAME TO "Shipment"`);
  await run(`CREATE UNIQUE INDEX "Shipment_bigshipOrderId_key" ON "Shipment"("bigshipOrderId")`);
  await run(`CREATE UNIQUE INDEX "Shipment_orderId_key" ON "Shipment"("orderId")`);
  await run("PRAGMA foreign_keys=ON");
  console.log("Shipment rebuilt");
}

await run(`CREATE TABLE IF NOT EXISTS "Warehouse" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "shipmozoId" TEXT NOT NULL,
  "addressTitle" TEXT NOT NULL,
  "name" TEXT,
  "phone" TEXT,
  "altPhone" TEXT,
  "email" TEXT,
  "addressLineOne" TEXT NOT NULL DEFAULT '',
  "addressLineTwo" TEXT,
  "pincode" TEXT NOT NULL DEFAULT '',
  "city" TEXT,
  "state" TEXT,
  "country" TEXT,
  "isDefault" BOOLEAN NOT NULL DEFAULT false,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
await run(`CREATE UNIQUE INDEX IF NOT EXISTS "Warehouse_brand_shipmozoId_key" ON "Warehouse"("brand","shipmozoId")`);

const after = await db.shipment.count();
const bigship = await db.shipment.count({ where: { provider: "bigship" } });
console.log("rows after:", after, "| provider=bigship:", bigship);
if (after !== before) throw new Error(`ROW COUNT CHANGED ${before} -> ${after}`);
await db.$disconnect();
console.log("OK");
