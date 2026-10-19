#!/usr/bin/env node
// Customer Support email sync trigger (cron). Like ndr-auto-reply-cron.mjs,
// this does not touch the DB or the mailbox itself: it POSTs to the running
// app's internal endpoint, which fetches new mail over IMAP and drafts AI
// replies (lib/supportEmail/sync.ts). Authenticated with AUTH_SECRET.
//
// Usage: node scripts/support-email-sync-cron.mjs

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
  const res = await fetch(`${BASE_URL}/api/internal/support-email-sync`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.AUTH_SECRET}` },
  });
  const data = await res.json();
  if (!res.ok || !data.ok) throw new Error(JSON.stringify(data));
  log(`support email sync: fetched=${JSON.stringify(data.fetched)} markedReplied=${data.markedReplied} classified=${data.classified} drafted=${data.drafted} autoSent=${data.autoSent ?? 0} errors=${data.draftErrors?.length ?? 0}`);
  if (data.learning) log(`learning: ${JSON.stringify(data.learning)}`);
  if (data.draftErrors?.length) log("errors:", JSON.stringify(data.draftErrors));
} catch (err) {
  log("FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
}
