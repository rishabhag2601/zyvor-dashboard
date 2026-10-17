#!/usr/bin/env node
// NDR reattempt-ticket auto-raise trigger (cron). Like auto-calling-cron.mjs,
// this does not touch the DB or webparex itself: it POSTs to the running
// app's internal endpoint, which raises a "Reattempt shipment" ticket for
// every NDR order without an open one (lib/ndrAutoRaise.ts). AUTH_SECRET.
//
// Usage: node scripts/ndr-auto-raise-cron.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/ndr-auto-raise`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(JSON.stringify(data));
  if (data.disabled) log("ndr auto-raise: disabled");
  else log(`ndr auto-raise: checked=${data.checked} raised=${data.raised.length}${data.raised.length ? ` (${data.raised.join(" ")})` : ""} alreadyOpen=${data.alreadyOpen.length} failed=${data.failed.length} skipped=${JSON.stringify(data.skipped)}`);
  if (data.failed?.length) log("failed:", JSON.stringify(data.failed));
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
