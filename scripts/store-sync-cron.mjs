#!/usr/bin/env node
// Shopify orders + Meta daily spend of the signup stores (cron, every 30 min).
// Like shipmozo-auto-sync-cron.mjs it doesn't touch any DB itself: it POSTs
// to the running app's internal endpoint (lib/integrations.ts
// syncSignupStores()), which writes only each signup store's own DB. The
// three original stores keep their own crons. AUTH_SECRET.
//
// Usage: node scripts/store-sync-cron.mjs

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const env = {};
for (const line of readFileSync(join(ROOT, ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const BASE_URL = "http://127.0.0.1:3000";
const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

try {
  const res = await fetch(`${BASE_URL}/api/internal/store-sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  for (const s of data.stores ?? []) {
    const f = (v) => (v === null ? "FAILED" : v === "not_connected" ? "not connected" : `${v}`);
    log(`${s.storeId}: shopify=${f(s.shopify)} meta=${f(s.meta)}${s.error ? ` ERROR ${s.error}` : ""}`);
  }
  if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}, see lines above`);
  log(`done in ${data.elapsedMs}ms (${(data.stores ?? []).length} stores)`);
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
