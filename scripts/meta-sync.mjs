#!/usr/bin/env node
// Meta data sync via Claude MCP — supports multiple ad accounts with brand tagging.
// Usage: node scripts/meta-sync.mjs [since] [until] [brand]
//   brand: "towish" | "shukham" | "all" (default: "all")
//   since/until: YYYY-MM-DD (optional — auto-detected from DB if omitted)
//
// Sync window: from the LAST date already in the DB (inclusive — that day is
// re-fetched so partial/live numbers get updated) through today (IST).
// Writes account-level rows to DailyMetric and ad-level rows to MetaAdHealth.

import { spawnSync } from "node:child_process";
import { createClient } from "@libsql/client";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dir = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DATABASE_PATH ?? join(__dir, "../prisma/dev.db");

const META_ACCOUNTS = {
  towish:  "27780849824935008",
  shukham: "842674085327055",
};

const db = createClient({ url: `file:${DB_PATH}` });

const argSince = process.argv[2] || "";
const argUntil = process.argv[3] || "";
const argBrand = process.argv[4] || "all";

const brandsToSync = argBrand === "all" ? Object.keys(META_ACCOUNTS) : [argBrand];
// "Today" in IST — the ad accounts run on Indian time, and UTC lags IST by 5:30.
const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const until = argUntil || todayIST();

const allSynced = [];

for (const brand of brandsToSync) {
  const accountId = META_ACCOUNTS[brand];
  if (!accountId) {
    console.error(`[meta-sync] Unknown brand: ${brand}`);
    continue;
  }

  // Since = last date with data, INCLUSIVE — that day is re-fetched to pick up
  // live spend that accrued after the previous sync.
  let since = argSince;
  if (!since) {
    const res = await db.execute({
      sql: "SELECT date FROM DailyMetric WHERE metaSpend > 0 AND brand = ? ORDER BY date DESC LIMIT 1",
      args: [brand],
    });
    if (res.rows.length > 0) {
      since = res.rows[0].date;
    } else {
      const d = new Date();
      d.setDate(d.getDate() - 90);
      since = d.toISOString().split("T")[0];
    }
  }
  if (since > until) since = until;

  console.error(`[meta-sync][${brand}] fetching ${since} → ${until} (account ${accountId})`);

  // ── Ask Claude to fetch via MCP ─────────────────────────────────────────────
  const prompt = `You have access to the mcp__claude_ai_Meta_ads__ads_get_ad_entities tool. Make these tool calls for ad_account_id "${accountId}":

CALL 1 (account-level daily metrics):
- fields: ["id", "amount_spent", "impressions", "reach", "clicks", "ctr", "actions:omni_purchase", "purchase_roas"]
- level: "account"
- time_range: "{\\"since\\":\\"${since}\\",\\"until\\":\\"${until}\\"}"
- time_increment: "1"

CALL 2 (ad-level daily metrics):
- fields: ["id", "name", "status", "campaign_id", "adset_id", "amount_spent", "impressions", "clicks", "ctr", "cpm", "cpc", "reach", "actions:omni_purchase"]
- level: "ad"
- time_range: "{\\"since\\":\\"${since}\\",\\"until\\":\\"${until}\\"}"
- time_increment: "1"

CALL 3 (adset names + budgets, only if CALL 2 returned any ads):
- fields: ["id", "name", "daily_budget"]
- level: "adset"

CALL 4 (campaign names, only if CALL 2 returned any ads):
- fields: ["id", "name"]
- level: "campaign"

CALL 5 (platform breakdown, daily — where sales come from: Facebook vs Instagram etc.):
- fields: ["amount_spent", "impressions", "clicks", "actions:omni_purchase"]
- level: "account"
- breakdowns: ["publisher_platform"]
- time_range: "{\\"since\\":\\"${since}\\",\\"until\\":\\"${until}\\"}"
- time_increment: "1"

After the tool calls, output ONLY one valid JSON object — no markdown, no explanation, no extra text — with exactly this shape:
{
  "daily": [{ "date": "YYYY-MM-DD", "spend": <float>, "impressions": <int>, "reach": <int>, "clicks": <int>, "ctr": <float>, "purchases": <int>, "roas": <float> }],
  "ads": [{ "date": "YYYY-MM-DD", "adId": "<string>", "adName": "<string>", "status": "<string>", "campaignId": "<string>", "adsetId": "<string>", "spend": <float>, "impressions": <int>, "clicks": <int>, "ctr": <float>, "cpm": <float>, "cpc": <float>, "purchases": <int>, "reach": <int> }],
  "adsets": [{ "id": "<string>", "name": "<string>", "dailyBudget": <float> }],
  "campaigns": [{ "id": "<string>", "name": "<string>" }],
  "platforms": [{ "date": "YYYY-MM-DD", "platform": "<string>", "spend": <float>, "impressions": <int>, "clicks": <int>, "purchases": <int> }]
}

Conversion rules for every numeric field:
- date: convert date_start from "D Month YYYY" format (e.g. "4 June 2026") to "YYYY-MM-DD"
- money (amount_spent, cpm, cpc, daily_budget): strip "₹", commas, spaces, " INR" — parse as float
- impressions, clicks, reach: strip commas — parse as integer
- ctr: strip "%" — parse as float
- purchases: if actions:omni_purchase is "Not available" use 0, else parse as integer
- roas: if purchase_roas is "Not available" use 0, else parse as float
- platform: use the publisher_platform breakdown value as-is (e.g. "facebook", "instagram", "audience_network", "messenger")
- If a tool call returns no entities, use an empty array for that key.`;

  // ANTHROPIC_API_KEY switches claude CLI to API-key auth, which has no
  // claude.ai MCP connectors — the Meta ads tool disappears. Strip it.
  // Inherit the real ambient HOME (needed for claude CLI to find its trust/
  // session config) — don't hardcode a deploy-specific user's home dir here.
  const claudeEnv = { ...process.env };
  delete claudeEnv.ANTHROPIC_API_KEY;

  const result = spawnSync("claude", ["-p", prompt, "--allowedTools", "mcp__claude_ai_Meta_ads__ads_get_ad_entities"], {
    encoding: "utf8",
    env: claudeEnv,
    timeout: 240_000,
    maxBuffer: 10 * 1024 * 1024,
  });

  if (result.error || result.status !== 0) {
    console.error(`[meta-sync][${brand}] claude failed:`, result.error?.message ?? result.stderr);
    continue;
  }

  const output = result.stdout.trim();
  const jsonMatch = output.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    console.error(`[meta-sync][${brand}] no JSON object in output:\n`, output.slice(0, 500));
    continue;
  }

  let data;
  try {
    data = JSON.parse(jsonMatch[0]);
  } catch (e) {
    console.error(`[meta-sync][${brand}] JSON parse failed:`, e.message);
    continue;
  }

  const daily = data.daily ?? [];
  const ads = data.ads ?? [];
  const adsetById = Object.fromEntries((data.adsets ?? []).map((a) => [a.id, a]));
  const campaignById = Object.fromEntries((data.campaigns ?? []).map((c) => [c.id, c]));
  const platforms = data.platforms ?? [];

  // ── Upsert into DB ──────────────────────────────────────────────────────────
  const now = new Date().toISOString();
  let synced = 0;
  for (const r of daily) {
    await db.execute({
      sql: `INSERT INTO DailyMetric (date, brand, metaSpend, impressions, reach, clicks, ctr, purchases, roas, shopifyOrders, shopifyRevenue, shopifyQuantity, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
            ON CONFLICT(date, brand) DO UPDATE SET
              metaSpend   = excluded.metaSpend,
              impressions = excluded.impressions,
              reach       = excluded.reach,
              clicks      = excluded.clicks,
              ctr         = excluded.ctr,
              purchases   = excluded.purchases,
              roas        = excluded.roas,
              updatedAt   = excluded.updatedAt`,
      args: [r.date, brand, r.spend, r.impressions, r.reach ?? 0, r.clicks, r.ctr, r.purchases, r.roas, now],
    });
    console.error(`[meta-sync][${brand}] ✓ ${r.date}  ₹${r.spend}  purchases=${r.purchases}`);
    synced++;
  }

  let adRows = 0;
  let adSkipped = 0;
  for (const a of ads) {
    // MetaAdHealth.date is NOT NULL — the MCP occasionally returns an aggregate
    // ad row with no date_start. Skip it rather than crashing the whole sync.
    if (!a.date || !a.adId) {
      adSkipped++;
      continue;
    }
    const adset = adsetById[a.adsetId] ?? {};
    const campaign = campaignById[a.campaignId] ?? {};
    await db.execute({
      sql: `INSERT INTO MetaAdHealth (date, brand, entityId, entityType, entityName, status, campaignId, campaignName, adSetId, adSetName, spend, impressions, clicks, ctr, cpm, cpc, purchases, reach, dailyBudget, updatedAt)
            VALUES (?, ?, ?, 'ad', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(date, brand, entityId) DO UPDATE SET
              entityName   = excluded.entityName,
              status       = excluded.status,
              campaignId   = excluded.campaignId,
              campaignName = excluded.campaignName,
              adSetId      = excluded.adSetId,
              adSetName    = excluded.adSetName,
              spend        = excluded.spend,
              impressions  = excluded.impressions,
              clicks       = excluded.clicks,
              ctr          = excluded.ctr,
              cpm          = excluded.cpm,
              cpc          = excluded.cpc,
              purchases    = excluded.purchases,
              reach        = excluded.reach,
              dailyBudget  = excluded.dailyBudget,
              updatedAt    = excluded.updatedAt`,
      args: [
        a.date, brand, a.adId, a.adName, a.status,
        a.campaignId ?? "", campaign.name ?? "", a.adsetId ?? "", adset.name ?? "",
        a.spend, a.impressions, a.clicks, a.ctr, a.cpm, a.cpc, a.purchases, a.reach,
        adset.dailyBudget ?? 0, now,
      ],
    });
    adRows++;
  }
  if (adRows > 0) console.error(`[meta-sync][${brand}] ✓ ${adRows} ad-health rows`);
  if (adSkipped > 0) console.error(`[meta-sync][${brand}] ⚠ skipped ${adSkipped} ad rows missing date/adId`);

  let platformRows = 0;
  for (const p of platforms) {
    if (!p.date || !p.platform) continue;
    await db.execute({
      sql: `INSERT INTO MetaPlatformInsight (date, brand, platform, spend, impressions, clicks, purchases, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(date, brand, platform) DO UPDATE SET
              spend       = excluded.spend,
              impressions = excluded.impressions,
              clicks      = excluded.clicks,
              purchases   = excluded.purchases,
              updatedAt   = excluded.updatedAt`,
      args: [p.date, brand, p.platform, p.spend, p.impressions, p.clicks, p.purchases, now],
    });
    platformRows++;
  }
  if (platformRows > 0) console.error(`[meta-sync][${brand}] ✓ ${platformRows} platform-insight rows`);

  allSynced.push({ brand, synced, adRows, platformRows, since, until });
}

db.close();
console.log(JSON.stringify({ ok: true, results: allSynced }));
