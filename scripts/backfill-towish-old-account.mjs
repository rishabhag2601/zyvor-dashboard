#!/usr/bin/env node
// One-time backfill: fetch June 4–27 2026 from old Towish account (1370908983627410)
// and upsert into DailyMetric with brand="towish".

import { spawnSync } from "node:child_process";
import { createClient } from "@libsql/client";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DATABASE_PATH ?? join(__dir, "../prisma/dev.db");
const db = createClient({ url: `file:${DB_PATH}` });

const OLD_ACCOUNT = "1370908983627410";
const SINCE = "2026-06-04";
const UNTIL = "2026-06-29";

console.error(`[backfill] fetching ${SINCE} → ${UNTIL} from old Towish account ${OLD_ACCOUNT}`);

const prompt = `Use the mcp__claude_ai_Meta_ads__ads_get_ad_entities tool with EXACTLY these parameters:
- ad_account_id: "${OLD_ACCOUNT}"
- fields: ["id", "amount_spent", "impressions", "clicks", "ctr", "actions:omni_purchase", "purchase_roas"]
- level: "account"
- time_range: "{\\"since\\":\\"${SINCE}\\",\\"until\\":\\"${UNTIL}\\"}"
- time_increment: "1"

After you receive the tool result, output ONLY a valid JSON array with no markdown, no explanation — just the raw JSON array starting with [ and ending with ].

Each element must have exactly these fields:
{ "date": "YYYY-MM-DD", "spend": <number>, "impressions": <integer>, "clicks": <integer>, "ctr": <float>, "purchases": <integer>, "roas": <float> }

Conversion rules:
- date: convert date_start from "D Month YYYY" to "YYYY-MM-DD"
- spend: strip "₹", commas, " INR" — parse as float
- impressions, clicks: strip commas — parse as integer
- ctr: strip "%" — parse as float
- purchases: if actions:omni_purchase is "Not available" use 0, else parse as integer
- roas: if purchase_roas is "Not available" use 0, else parse as float`;

const result = spawnSync("claude", ["-p", prompt, "--allowedTools", "mcp__claude_ai_Meta_ads__ads_get_ad_entities"], {
  encoding: "utf8",
  env: { ...process.env, HOME: "/home/ubuntu" },
  timeout: 120_000,
  maxBuffer: 10 * 1024 * 1024,
});

if (result.error || result.status !== 0) {
  console.error("[backfill] claude failed:", result.error?.message ?? result.stderr);
  process.exit(1);
}

const jsonMatch = result.stdout.trim().match(/\[[\s\S]*\]/);
if (!jsonMatch) {
  console.error("[backfill] no JSON array in output:\n", result.stdout.slice(0, 500));
  process.exit(1);
}

const rows = JSON.parse(jsonMatch[0]);
const now = new Date().toISOString();
let synced = 0;

for (const r of rows) {
  await db.execute({
    sql: `INSERT INTO DailyMetric (date, brand, metaSpend, impressions, clicks, ctr, purchases, roas, shopifyOrders, shopifyRevenue, shopifyQuantity, updatedAt)
          VALUES (?, 'towish', ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
          ON CONFLICT(date, brand) DO UPDATE SET
            metaSpend   = excluded.metaSpend,
            impressions = excluded.impressions,
            clicks      = excluded.clicks,
            ctr         = excluded.ctr,
            purchases   = excluded.purchases,
            roas        = excluded.roas,
            updatedAt   = excluded.updatedAt`,
    args: [r.date, r.spend, r.impressions, r.clicks, r.ctr, r.purchases, r.roas, now],
  });
  console.error(`[backfill] ✓ ${r.date}  ₹${r.spend}  imp=${r.impressions}  purchases=${r.purchases}`);
  synced++;
}

db.close();
console.log(`Backfilled ${synced} days from old Towish account.`);
