#!/usr/bin/env node
// NDR ticket follow-up trigger (cron, once a day). Like ndr-auto-raise-cron.mjs,
// this does not touch the DB or webparex itself: it POSTs to the running
// app's internal endpoint, which comments on quiet reattempt tickets of NDR
// orders the customer agreed to on a call (lib/ndrTicketFollowUp.ts). AUTH_SECRET.
//
// Usage: node scripts/ndr-ticket-followup-cron.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/ndr-ticket-followup`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(JSON.stringify(data));
  if (data.disabled) log("ndr follow-up: disabled");
  else log(`ndr follow-up: checked=${data.checked} agreed=${data.agreed} posted=${data.posted.length}${data.posted.length ? ` (${data.posted.join(" ")})` : ""} failed=${data.failed.length} skipped=${JSON.stringify(data.skipped)}`);
  if (data.failed?.length) log("failed:", JSON.stringify(data.failed));
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
