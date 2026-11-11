#!/usr/bin/env node
// WhatsApp due-event trigger (cron, every 2 min). Does not touch the DB
// itself: it POSTs to the running app's internal endpoint, which sends the
// due delayed automations and abandoned-cart steps (lib/whatsapp/process.ts).
// AUTH_SECRET.
//
// Usage: node scripts/wa-process-cron.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/wa-process`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
  // Quiet when idle: log only ticks that sent something.
  if (data.processed) log(`processed=${data.processed}`);
  if (data.xAuthRetry?.ran) log(`x auth_pending retry: ${JSON.stringify(data.xAuthRetry)}`);
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
