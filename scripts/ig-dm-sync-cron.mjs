#!/usr/bin/env node
// Zyvor Instagram DM sync trigger (cron, every 5 min). Like
// ad-comments-sync-zyvor.mjs, it does not touch the DB or Meta itself: it
// POSTs to the running app's internal endpoint, which runs lib/igDm/sync.ts
// (store messages, draft replies, auto-send switched-on reply types).
// Authenticated with AUTH_SECRET. No zyvor-db.lock needed: the app writes.
//
// Usage: node scripts/ig-dm-sync-cron.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/ig-dm-sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok && !data.conversations) throw new Error(JSON.stringify(data));
  log(
    `ig dm sync: ${data.ok ? "ok" : "failed"} conversations=${data.conversations ?? 0} new=${data.newMessages ?? 0} waiting=${data.waiting ?? 0} drafted=${data.drafted ?? 0} autoSent=${data.autoSent ?? 0} held=${data.held ?? 0}${data.catalogError ? ` catalogError="${data.catalogError}"` : ""}${data.learnError ? ` learnError="${data.learnError}"` : ""}`
  );
  if (!data.ok && data.error) log("detail:", data.error);
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
