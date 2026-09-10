#!/usr/bin/env node
// One-time (re-runnable) import of an India Post pincode->district/state CSV
// into the Pincode reference table (see prisma/schema.prisma for why district,
// not the raw post-office name, is what gets stored as "place"). Zyvor-scoped
// by default (prisma/zyvor.db) since that's the only brand using this so far —
// override via DATABASE_PATH to import elsewhere.
//
//   node scripts/import-pincodes.mjs <path-to-csv>
//   DATABASE_PATH=prisma/zyvor.db node scripts/import-pincodes.mjs pincodes.csv
//
// Source CSV is one row per POST OFFICE (not per pincode) — columns include
// circlename,regionname,divisionname,officename,pincode,officetype,delivery,
// district,statename,latitude,longitude. Only pincode/district/statename are
// used. ~89% of pincodes have multiple officename rows; only ~7.5% have
// genuinely conflicting districts (real district-boundary pincodes, not data
// noise) — those are resolved by first-occurrence-in-file wins, same as any
// other duplicate. Upsert by pincode, so re-running with an updated CSV
// refreshes existing rows instead of erroring or duplicating.

import { readFileSync } from "node:fs";
import { createClient } from "@libsql/client";

const csvPath = process.argv[2];
if (!csvPath) {
  console.error("Usage: node scripts/import-pincodes.mjs <path-to-csv>");
  process.exit(1);
}

const DB_PATH = process.env.DATABASE_PATH || "prisma/zyvor.db";
const SQLITE_BUSY_TIMEOUT_MS = 30_000;

// Minimal RFC4180-ish CSV line splitter — handles quoted fields with embedded
// commas (this dataset quotes circlename/regionname/divisionname/officename),
// which a naive split(",") would break on. No embedded-newline support needed
// (source file has none — verified during inspection).
function parseCsvLine(line) {
  const out = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuotes = false;
      } else cur += c;
    } else {
      if (c === '"') inQuotes = true;
      else if (c === ",") { out.push(cur); cur = ""; }
      else cur += c;
    }
  }
  out.push(cur);
  return out;
}

function titleCase(s) {
  return s.trim().toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

console.log(`[import-pincodes] reading ${csvPath}`);
const raw = readFileSync(csvPath, "utf8");
const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
const header = parseCsvLine(lines[0]).map((h) => h.trim());
const pincodeIdx = header.indexOf("pincode");
const districtIdx = header.indexOf("district");
const stateIdx = header.indexOf("statename");
if (pincodeIdx < 0 || districtIdx < 0 || stateIdx < 0) {
  console.error(`[import-pincodes] expected columns pincode/district/statename, got: ${header.join(", ")}`);
  process.exit(1);
}

// First-occurrence-wins dedupe — same tie-break documented in schema.prisma.
const byPincode = new Map();
let rowCount = 0;
for (let i = 1; i < lines.length; i++) {
  const cols = parseCsvLine(lines[i]);
  const pincode = (cols[pincodeIdx] || "").trim();
  if (!pincode) continue;
  rowCount++;
  if (byPincode.has(pincode)) continue;
  byPincode.set(pincode, {
    district: titleCase(cols[districtIdx] || ""),
    state: titleCase(cols[stateIdx] || ""),
  });
}
console.log(`[import-pincodes] parsed ${rowCount} rows, ${byPincode.size} distinct pincodes`);

const db = createClient({ url: `file:${DB_PATH}` });
await db.execute(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
await db.execute(`PRAGMA journal_mode=WAL;`);

console.log(`[import-pincodes] upserting into ${DB_PATH}…`);
const entries = [...byPincode.entries()];
const BATCH_SIZE = 500;
let upserted = 0;
for (let i = 0; i < entries.length; i += BATCH_SIZE) {
  const batch = entries.slice(i, i + BATCH_SIZE);
  const statements = batch.map(([pincode, { district, state }]) => ({
    sql: `INSERT INTO "Pincode" ("pincode", "district", "state", "updatedAt")
          VALUES (?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT("pincode") DO UPDATE SET "district" = excluded."district", "state" = excluded."state", "updatedAt" = CURRENT_TIMESTAMP`,
    args: [pincode, district, state],
  }));
  await db.batch(statements, "write");
  upserted += batch.length;
  if (upserted % 5000 < BATCH_SIZE) console.log(`[import-pincodes] ${upserted}/${entries.length}`);
}

const { rows } = await db.execute(`SELECT COUNT(*) as c FROM "Pincode"`);
console.log(`[import-pincodes] done — ${upserted} pincodes upserted, ${rows[0].c} total rows now in Pincode table`);
