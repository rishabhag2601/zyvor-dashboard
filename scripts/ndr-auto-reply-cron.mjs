#!/usr/bin/env node
// NDR AI auto-reply cron trigger — unlike sync-zyvor.mjs etc this does NOT
// talk to the DB or webparex directly. The actual classify+reply logic
// (app/api/shipmozo/ndr-auto-reply.ts) lives inside the running Next.js
// process so it shares its in-memory webparex rate limiter/token cache with
// the rest of the app instead of needing a second mirrored implementation.
// This script is just the scheduler: POST to the internal-only endpoint,
// authenticated with AUTH_SECRET (same Bearer pattern as /api/ingest).
//
// Usage: node scripts/ndr-auto-reply-cron.mjs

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

const AUTH_SECRET = env.AUTH_SECRET;
const BASE_URL = "http://127.0.0.1:3000";
const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

try {
  const res = await fetch(`${BASE_URL}/api/internal/ndr-auto-reply-cron`, {
    method: "POST",
    headers: { Authorization: `Bearer ${AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(data));
  log(`auto-reply pass: checked=${data.checked} replied=${data.autoReplied} flagged=${data.flagged} skipped=${data.skipped} errors=${data.errors?.length ?? 0}`);
  if (data.errors?.length) log("errors:", JSON.stringify(data.errors));
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
