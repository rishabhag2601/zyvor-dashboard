// One-time migration: move every brand='zyvor' row out of prisma/dev.db and
// into prisma/zyvor.db (created via `DATABASE_PATH=prisma/zyvor.db npx prisma db push`).
// Setting is intentionally excluded — it mixes global keys with "<brand>:key"
// prefixed rows in one shared table and always stays in dev.db (see lib/db.ts).
//
// Run once: node prisma/split-zyvor-db.js
// Safe to re-run: skips tables that already have 0 zyvor rows in dev.db.
const path = require("path");
const { createClient } = require("@libsql/client");

const TABLES = [
  "BankEntry", "Expense", "Order", "ChatMessage", "ProductPriceHistory",
  "MetaAdHealth", "ProductCost", "WaContact", "WaTemplate", "WaAutomation",
  "WaMessage", "WaCampaign", "WaEvent", "Warehouse", "MetaPlatformInsight",
  "MetaCreative", "DailyMetric", "Shipment",
];

const mainDb = createClient({ url: `file:${path.join(__dirname, "dev.db")}` });
const zyvorDb = createClient({ url: `file:${path.join(__dirname, "zyvor.db")}` });

async function migrateTable(table) {
  const cols = (await mainDb.execute(`PRAGMA table_info("${table}")`)).rows.map((r) => r.name);
  const colList = cols.map((c) => `"${c}"`).join(", ");
  const placeholders = cols.map(() => "?").join(", ");

  const source = await mainDb.execute({
    sql: `SELECT ${colList} FROM "${table}" WHERE brand = 'zyvor'`,
    args: [],
  });

  if (source.rows.length === 0) {
    console.log(`${table}: 0 zyvor rows, skipping`);
    return;
  }

  const inserts = source.rows.map((row) => ({
    sql: `INSERT INTO "${table}" (${colList}) VALUES (${placeholders})`,
    args: cols.map((c) => row[c]),
  }));

  let copied = 0;
  try {
    await zyvorDb.batch(inserts, "write");
    copied = source.rows.length;
  } catch (e) {
    throw new Error(`${table}: copy failed, dev.db left untouched — ${e.message}`);
  }

  if (copied !== source.rows.length) {
    throw new Error(`${table}: copied ${copied} but source had ${source.rows.length}, aborting before delete`);
  }

  const del = await mainDb.execute({ sql: `DELETE FROM "${table}" WHERE brand = 'zyvor'`, args: [] });
  console.log(`${table}: source=${source.rows.length} copied=${copied} deleted=${del.rowsAffected}`);
}

(async () => {
  for (const table of TABLES) {
    await migrateTable(table);
  }
  console.log("Done.");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
