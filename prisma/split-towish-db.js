// One-time migration (2026-09-25): move every brand='towish' row out of
// prisma/dev.db into prisma/towish.db (created via
// `DATABASE_PATH=prisma/towish.db npx prisma db push`), the same way
// split-zyvor-db.js did for Zyvor. Every table that has a `brand` column is
// considered, not a fixed list, so nothing Towish-owned is left behind.
// Setting (global + "<brand>:key" rows) and other brand-less shared tables
// stay in dev.db (see lib/db.ts).
//
// Run once: node prisma/split-towish-db.js
// Safe to re-run: tables with 0 towish rows in dev.db are skipped. Each table
// is copied, the copy is verified by count, and only then deleted from dev.db.
const path = require("path");
const { createClient } = require("@libsql/client");

const mainDb = createClient({ url: `file:${path.join(__dirname, "dev.db")}` });
const towishDb = createClient({ url: `file:${path.join(__dirname, "towish.db")}` });

async function tablesWithBrand() {
  const t = (await mainDb.execute(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '_prisma%' AND name NOT LIKE 'sqlite%'`)).rows.map((r) => r.name);
  const out = [];
  for (const name of t) {
    const cols = (await mainDb.execute(`PRAGMA table_info("${name}")`)).rows.map((r) => r.name);
    if (cols.includes("brand") && name !== "Setting") out.push(name);
  }
  return out;
}

async function migrateTable(table) {
  const cols = (await mainDb.execute(`PRAGMA table_info("${table}")`)).rows.map((r) => r.name);
  const colList = cols.map((c) => `"${c}"`).join(", ");
  const placeholders = cols.map(() => "?").join(", ");
  const source = await mainDb.execute(`SELECT ${colList} FROM "${table}" WHERE brand = 'towish'`);
  if (source.rows.length === 0) return;

  await towishDb.batch(source.rows.map((row) => ({
    sql: `INSERT INTO "${table}" (${colList}) VALUES (${placeholders})`,
    args: cols.map((c) => row[c]),
  })), "write");

  const inTarget = (await towishDb.execute(`SELECT count(*) c FROM "${table}" WHERE brand = 'towish'`)).rows[0].c;
  if (Number(inTarget) < source.rows.length) {
    throw new Error(`${table}: towish.db has ${inTarget} rows but source had ${source.rows.length}, aborting before delete`);
  }
  const del = await mainDb.execute(`DELETE FROM "${table}" WHERE brand = 'towish'`);
  console.log(`${table}: source=${source.rows.length} in towish.db=${inTarget} deleted from dev.db=${del.rowsAffected}`);
}

(async () => {
  for (const table of await tablesWithBrand()) await migrateTable(table);
  console.log("Done.");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
