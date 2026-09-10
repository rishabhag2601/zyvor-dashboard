#!/usr/bin/env node
// Sync Meta ad data for a date range to the dashboard DB via /api/sync/meta.
// Claude runs this after fetching data via the Meta MCP connector.
// Usage: node scripts/sync-meta-today.mjs <json-file-from-mcp>
// The JSON file is the raw MCP tool-result file (same format as ingest-meta-mcp.mjs uses).

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const MCP_FILE = process.argv[2];
if (!MCP_FILE) { console.error("Usage: node scripts/sync-meta-today.mjs <mcp-result-file>"); process.exit(1); }

const envPath = join(dirname(fileURLToPath(import.meta.url)), "../.env.local");
const env = {};
for (const line of readFileSync(envPath, "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const AUTH_SECRET = env.AUTH_SECRET;
const BASE_URL = "http://localhost:3000";

const MONTH_MAP = {
  january:"01",february:"02",march:"03",april:"04",may:"05",june:"06",
  july:"07",august:"08",september:"09",october:"10",november:"11",december:"12",
};

function parseMetaDate(str) {
  const parts = str.trim().split(/\s+/);
  const day = String(parseInt(parts[0], 10)).padStart(2, "0");
  const mon = MONTH_MAP[parts[1].toLowerCase()] || "01";
  return `${parts[2]}-${mon}-${day}`;
}
function parseNum(s) { return parseFloat(String(s ?? 0).replace(/[^0-9.]/g, "")) || 0; }
function parseInt2(s) { return parseInt(String(s ?? 0).replace(/[^0-9]/g, ""), 10) || 0; }

const raw = readFileSync(MCP_FILE, "utf8");
let entities;
try { const outer = JSON.parse(raw); entities = JSON.parse(outer.ad_entities); }
catch { entities = JSON.parse(raw); }
const arr = Array.isArray(entities) ? entities : Object.values(entities);

const rows = arr.map(e => ({
  date: parseMetaDate(e.date_start),
  spend: parseNum(e.amount_spent),
  impressions: parseInt2(e.impressions),
  clicks: parseInt2(e.clicks),
  ctr: parseNum(e.ctr),
  purchases: parseInt2(e["actions:omni_purchase"] ?? "0"),
  roas: parseNum(e.purchase_roas),
})).sort((a, b) => a.date.localeCompare(b.date));

console.log(`Syncing ${rows.length} days (${rows[0]?.date} → ${rows.at(-1)?.date})...`);

const res = await fetch(`${BASE_URL}/api/sync/meta`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_SECRET}` },
  body: JSON.stringify({ rows }),
});
const data = await res.json();
if (!res.ok) throw new Error(JSON.stringify(data));
console.log(`✓ Synced ${data.synced} days to DB.`);
