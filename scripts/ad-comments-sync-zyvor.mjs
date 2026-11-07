#!/usr/bin/env node
// Zyvor social comments sync trigger (cron): Facebook + Instagram comments on
// active ads and recent organic posts. Like support-email-sync-cron.mjs, this
// does not touch the DB or Meta itself: it POSTs to the running app's
// internal endpoint, which runs lib/adComments/sync.ts (read, classify,
// auto-reply / auto-hide per Settings). Authenticated with AUTH_SECRET.
// No zyvor-db.lock needed: the app process does the writes.
//
// Usage: node scripts/ad-comments-sync-zyvor.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/comments-sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(data));
  const p = data.platforms ?? {};
  const plat = (k) => (p[k] ? `${k}=${p[k].ok ? "ok" : p[k].reason} posts=${p[k].postsSeen} comments=${p[k].commentsSeen}` : `${k}=-`);
  log(
    `comments sync: ${data.ok ? "ok" : `${data.reason}`} ${plat("facebook")} ${plat("instagram")} new=${data.newComments ?? 0} classified=${data.classified ?? 0} autoReplied=${data.autoReplied ?? 0} autoHidden=${data.autoHidden ?? 0} autoDeleted=${data.autoDeleted ?? 0}${data.catalogError ? ` catalogError="${data.catalogError}"` : ""}${data.learnError ? ` learnError="${data.learnError}"` : ""}`
  );
  if (!data.ok && data.error) log("detail:", data.error);
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
