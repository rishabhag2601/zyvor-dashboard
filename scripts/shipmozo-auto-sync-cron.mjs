#!/usr/bin/env node
// Shopify → Shipmozo → dashboard order sync trigger (cron, every 5 min).
// Like ndr-auto-raise-cron.mjs, this does not touch the DB or webparex
// itself: it POSTs to the running app's internal endpoint, which runs the
// "Sync Shopify" and "Sync Shimozo" buttons' logic for Zyvor and Towish
// (lib/shipmozoAutoSync.ts). AUTH_SECRET.
//
// Usage: node scripts/shipmozo-auto-sync-cron.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/shipmozo-auto-sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  for (const b of data.brands ?? []) {
    if (b.disabled) { log(`${b.brand}: disabled`); continue; }
    const p = b.panel;
    log(`${b.brand}: channel=${b.channel?.ok ? "ok" : `FAILED (${b.channel?.message})`}` +
      (p ? ` panel synced=${p.synced} notFound=${p.notFound} failed=${p.failed} of ${p.total} (${p.apiCalls} pages, ${p.dateFrom}..${p.dateTo})` : "") +
      ` blank ${b.blankBefore ?? "?"}->${b.blankAfter ?? "?"}` +
      (b.error ? ` ERROR ${b.error}` : ""));
  }
  if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}, see lines above`);
  log(`done in ${data.elapsedMs}ms`);
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
