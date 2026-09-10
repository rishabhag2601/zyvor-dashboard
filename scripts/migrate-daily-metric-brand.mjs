// One-time migration: adds brand column to DailyMetric.
// Run BEFORE `npx prisma db push` — saves existing rows, then re-inserts with brand="towish".
// Run AFTER `npx prisma db push` to restore the data.
//
// Usage:
//   node scripts/migrate-daily-metric-brand.mjs dump    # step 1: save data to /tmp/dm-backup.json
//   npx prisma db push                                   # step 2: apply schema
//   node scripts/migrate-daily-metric-brand.mjs restore  # step 3: re-insert with brand

import { createClient } from "@libsql/client";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DATABASE_PATH ?? join(__dir, "../prisma/dev.db");
const BACKUP = "/tmp/dm-backup.json";

const db = createClient({ url: `file:${DB_PATH}` });
const cmd = process.argv[2];

if (cmd === "dump") {
  const res = await db.execute("SELECT * FROM DailyMetric");
  const rows = res.rows.map((r) => ({ ...r }));
  writeFileSync(BACKUP, JSON.stringify(rows, null, 2));
  console.log(`Dumped ${rows.length} rows to ${BACKUP}`);

} else if (cmd === "restore") {
  const rows = JSON.parse(readFileSync(BACKUP, "utf8"));
  const now = new Date().toISOString();
  let inserted = 0;
  for (const r of rows) {
    await db.execute({
      sql: `INSERT INTO DailyMetric (date, brand, metaSpend, impressions, clicks, ctr, purchases, roas, shopifyOrders, shopifyRevenue, shopifyQuantity, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(date, brand) DO UPDATE SET
              metaSpend=excluded.metaSpend, impressions=excluded.impressions,
              clicks=excluded.clicks, ctr=excluded.ctr, purchases=excluded.purchases,
              roas=excluded.roas, shopifyOrders=excluded.shopifyOrders,
              shopifyRevenue=excluded.shopifyRevenue, shopifyQuantity=excluded.shopifyQuantity,
              updatedAt=excluded.updatedAt`,
      args: [
        r.date, "towish",
        r.metaSpend ?? 0, r.impressions ?? 0, r.clicks ?? 0,
        r.ctr ?? 0, r.purchases ?? 0, r.roas ?? 0,
        r.shopifyOrders ?? 0, r.shopifyRevenue ?? 0, r.shopifyQuantity ?? 0,
        now,
      ],
    });
    inserted++;
  }
  console.log(`Restored ${inserted} rows with brand="towish"`);

} else {
  console.error("Usage: node migrate-daily-metric-brand.mjs [dump|restore]");
  process.exit(1);
}

db.close();
