#!/usr/bin/env node
// Scheduled AI calling trigger (cron). Like support-email-sync-cron.mjs, this
// does not touch the DB or dial anyone itself: it POSTs to the running app's
// internal endpoint, which starts a calling run when an IST slot window is
// open (lib/voiceAgent/autoCalling.ts). Authenticated with AUTH_SECRET.
//
// Usage: node scripts/auto-calling-cron.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/auto-calling`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(JSON.stringify(data));
  // Quiet outside the slots, so the log only shows real activity.
  if (data.action !== "outside_slots" && data.action !== "disabled") log(`auto calling: ${JSON.stringify(data)}`);
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
