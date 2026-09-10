#!/usr/bin/env node
// Creates the WhatsApp engagement engine tables (all brand-scoped) and adds the
// phone/email/checkoutId columns to Order. Idempotent.
//   node scripts/migrate-whatsapp.mjs
import { createClient } from "@libsql/client";
import path from "node:path";

const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
const db = createClient({ url: `file:${dbPath}` });

async function addColumn(table, col, ddl) {
  const info = await db.execute(`PRAGMA table_info("${table}")`);
  if (!info.rows.some((r) => r.name === col)) {
    await db.execute(`ALTER TABLE "${table}" ADD COLUMN ${ddl}`);
    console.log(`  + ${table}.${col}`);
  }
}

// Order: capture customer contact + checkout linkage from Shopify.
await addColumn("Order", "phone", `"phone" TEXT`);
await addColumn("Order", "email", `"email" TEXT`);
await addColumn("Order", "checkoutId", `"checkoutId" TEXT`);

await db.execute(`CREATE TABLE IF NOT EXISTS "WaContact" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "name" TEXT,
  "email" TEXT,
  "optedIn" BOOLEAN NOT NULL DEFAULT true,
  "optOutAt" DATETIME,
  "tags" TEXT NOT NULL DEFAULT '[]',
  "lastOrderAt" DATETIME,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
await db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS "WaContact_brand_phone_key" ON "WaContact"("brand","phone")`);

await db.execute(`CREATE TABLE IF NOT EXISTS "WaTemplate" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "metaName" TEXT NOT NULL DEFAULT '',
  "category" TEXT NOT NULL DEFAULT 'UTILITY',
  "language" TEXT NOT NULL DEFAULT 'en',
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "headerType" TEXT NOT NULL DEFAULT 'NONE',
  "headerText" TEXT NOT NULL DEFAULT '',
  "bodyText" TEXT NOT NULL,
  "footerText" TEXT NOT NULL DEFAULT '',
  "buttons" TEXT NOT NULL DEFAULT '[]',
  "variables" TEXT NOT NULL DEFAULT '[]',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
await db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS "WaTemplate_brand_key_key" ON "WaTemplate"("brand","key")`);

await db.execute(`CREATE TABLE IF NOT EXISTS "WaAutomation" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "trigger" TEXT NOT NULL,
  "templateKey" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "delayMinutes" INTEGER NOT NULL DEFAULT 0,
  "config" TEXT NOT NULL DEFAULT '{}',
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
await db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS "WaAutomation_brand_trigger_key" ON "WaAutomation"("brand","trigger")`);

await db.execute(`CREATE TABLE IF NOT EXISTS "WaMessage" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "contactPhone" TEXT NOT NULL,
  "direction" TEXT NOT NULL DEFAULT 'out',
  "templateKey" TEXT NOT NULL DEFAULT '',
  "trigger" TEXT NOT NULL DEFAULT '',
  "campaignId" INTEGER,
  "orderName" TEXT NOT NULL DEFAULT '',
  "waMessageId" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'queued',
  "error" TEXT NOT NULL DEFAULT '',
  "body" TEXT NOT NULL DEFAULT '',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
await db.execute(`CREATE INDEX IF NOT EXISTS "WaMessage_brand_createdAt_idx" ON "WaMessage"("brand","createdAt")`);
await db.execute(`CREATE INDEX IF NOT EXISTS "WaMessage_waMessageId_idx" ON "WaMessage"("waMessageId")`);

await db.execute(`CREATE TABLE IF NOT EXISTS "WaCampaign" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "templateKey" TEXT NOT NULL,
  "segment" TEXT NOT NULL DEFAULT '{}',
  "status" TEXT NOT NULL DEFAULT 'draft',
  "scheduledAt" DATETIME,
  "totalCount" INTEGER NOT NULL DEFAULT 0,
  "sentCount" INTEGER NOT NULL DEFAULT 0,
  "failedCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);

await db.execute(`CREATE TABLE IF NOT EXISTS "WaEvent" (
  "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
  "brand" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "runAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "payload" TEXT NOT NULL DEFAULT '{}',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" TEXT NOT NULL DEFAULT '',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
)`);
await db.execute(`CREATE UNIQUE INDEX IF NOT EXISTS "WaEvent_brand_dedupeKey_key" ON "WaEvent"("brand","dedupeKey")`);
await db.execute(`CREATE INDEX IF NOT EXISTS "WaEvent_status_runAt_idx" ON "WaEvent"("status","runAt")`);

console.log("WhatsApp engine tables ready");
