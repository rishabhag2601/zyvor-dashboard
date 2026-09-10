#!/usr/bin/env node
// Meta data sync for Zyvor — direct Graph API (not Claude MCP), since Zyvor's
// real ad account (27654168654168216) isn't MCP-queryable yet (Meta's own
// rollout gate — see project_pnl_rto_product_cost / Meta-ads memory). Token
// resolution: ZYVOR_ADS_TOKEN env var wins if set, else falls back to
// Setting("zyvor:meta_access_token") (mainDb) — same "env overrides DB"
// convention as lib/whatsapp/config.ts's getWaConfig. The env var is loaded
// explicitly from .env.local below because this script also runs standalone
// from cron (crontab -l), whose environment does NOT auto-source .env.local
// the way the Next.js/PM2 process does — without this, ZYVOR_ADS_TOKEN would
// only take effect for the button-triggered paths (exec() inherits the
// Next.js process's env) and silently NOT for the 30-min cron sync.
// Writes the same DailyMetric/MetaAdHealth/MetaPlatformInsight shape that
// scripts/meta-sync.mjs (the MCP path for towish/shukham) writes, so the
// dashboard's daily chart / ad-health table / platform split work identically
// regardless of which sync path fed them.
//
// Usage: node scripts/meta-sync-zyvor.mjs [since] [until]
//   since/until: YYYY-MM-DD (optional — auto-detected from DB if omitted)

import { createClient } from "@libsql/client";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import dotenv from "dotenv";

const __dir = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dir, "../.env.local"), quiet: true }); // does not override already-set env vars (e.g. inherited from the Next.js process)
const MAIN_DB_PATH = process.env.DATABASE_PATH ?? join(__dir, "../prisma/dev.db");
const ZYVOR_DB_PATH = process.env.ZYVOR_DATABASE_PATH ?? join(__dir, "../prisma/zyvor.db");

const mainDb = createClient({ url: `file:${MAIN_DB_PATH}` });
const db = createClient({ url: `file:${ZYVOR_DB_PATH}` });

// WAL + busy_timeout — this script and sync-zyvor.mjs both write zyvor.db on
// independent cron schedules with no shared lock; this was the actual cause
// of the 1,008 SQLITE_BUSY crashes seen in logs/meta-sync-zyvor.log. WAL lets
// a reader proceed during a write; busy_timeout makes a blocked writer WAIT
// (up to this many ms) instead of throwing SQLITE_BUSY immediately.
// busy_timeout is per-connection, so this must run on every connection this
// script opens (both mainDb and db), not just once globally.
const SQLITE_BUSY_TIMEOUT_MS = 5000;
async function applyPragmas() {
  try {
    await db.execute("PRAGMA journal_mode=WAL;");
    await db.execute(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
    await mainDb.execute("PRAGMA journal_mode=WAL;");
    await mainDb.execute(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (err) {
    console.error("[meta-sync-zyvor] failed to apply PRAGMAs (journal_mode/busy_timeout):", err instanceof Error ? err.message : err);
  }
}
await applyPragmas();

const brand = "zyvor";
const GRAPH = "https://graph.facebook.com/v20.0";

async function getSetting(key) {
  const res = await mainDb.execute({ sql: "SELECT value FROM Setting WHERE key = ?", args: [key] });
  return res.rows[0]?.value ?? null;
}

const [settingToken, ACCOUNT] = await Promise.all([
  getSetting("zyvor:meta_access_token"),
  getSetting("zyvor:meta_ad_account_id"),
]);
const TOKEN = process.env.ZYVOR_ADS_TOKEN || settingToken;
const tokenSource = process.env.ZYVOR_ADS_TOKEN ? "env:ZYVOR_ADS_TOKEN" : "Setting(zyvor:meta_access_token)";
console.error(`[meta-sync-zyvor] token source: ${tokenSource}`);

if (!TOKEN || !ACCOUNT) {
  console.error(`[meta-sync-zyvor] missing token or ad account (token=${!!TOKEN} account=${!!ACCOUNT})`);
  process.exit(1);
}

const todayIST = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

const argSince = process.argv[2] || "";
const argUntil = process.argv[3] || "";
const until = argUntil || todayIST();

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

console.error(`[meta-sync-zyvor] fetching ${since} → ${until} (account ${ACCOUNT})`);

// ── Graph API helpers ────────────────────────────────────────────────────────
async function graphGetAll(path, params, limit = "500") {
  const rows = [];
  let url = `${GRAPH}/${path}?${new URLSearchParams({ ...params, access_token: TOKEN, limit })}`;
  let pages = 0;
  while (url && pages < 40) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) throw new Error(`Graph API error (${path}): ${data.error.message}`);
    rows.push(...(data.data ?? []));
    url = data.paging?.next ?? null;
    pages++;
  }
  return rows;
}

function getAction(actions, types) {
  if (!actions) return 0;
  for (const t of types) {
    const found = actions.find((a) => a.action_type === t);
    if (found) return found.value;
  }
  return 0;
}

const PURCHASE_TYPES = ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase"];

// ── Account-level daily insights ────────────────────────────────────────────
const accountDaily = await graphGetAll(`act_${ACCOUNT}/insights`, {
  fields: "spend,impressions,reach,clicks,ctr,actions,action_values",
  time_range: JSON.stringify({ since, until }),
  time_increment: "1",
});

const daily = accountDaily.map((r) => {
  const spend = parseFloat(r.spend || "0");
  const purchases = parseInt(getAction(r.actions, PURCHASE_TYPES), 10) || 0;
  const purchaseValue = parseFloat(getAction(r.action_values, PURCHASE_TYPES)) || 0;
  return {
    date: r.date_start,
    spend,
    impressions: parseInt(r.impressions || "0", 10),
    reach: parseInt(r.reach || "0", 10),
    clicks: parseInt(r.clicks || "0", 10),
    ctr: parseFloat(r.ctr || "0"),
    purchases,
    roas: spend > 0 ? purchaseValue / spend : 0,
  };
});

// ── Ad metadata (name/status/campaign/adset/budget/creative) — static, not date-scoped ──
// creative{...} expansion pulled in here (not a separate call) so the
// video-vs-image split (app/api/meta/creatives/route.ts) has data for Zyvor —
// Zyvor's account isn't MCP-eligible so it can't use scripts/meta-sync-creatives.mjs
// (the "↻ Sync Creatives" button's MCP path), which only knows towish/shukham.
// effective_status default only returns ACTIVE/PAUSED-ish ads — MetaAdHealth
// has 90 days of history including ads Meta has since ARCHIVED, which would
// otherwise silently miss creative data and pile into the "unknown" bucket.
// DELETED is deliberately excluded — Graph API 400s ("Cannot request deleted
// objects") if it's included alongside other statuses.
const AD_STATUSES = JSON.stringify([
  "ACTIVE", "PAUSED", "ARCHIVED", "PENDING_REVIEW", "DISAPPROVED",
  "PREAPPROVED", "PENDING_BILLING_INFO", "CAMPAIGN_PAUSED", "ADSET_PAUSED",
  "IN_PROCESS", "WITH_ISSUES",
]);
// limit=100 (not the default 500) — this account's access tier rejects
// large pages of this query with "Please reduce the amount of data you're
// asking for" once asset_feed_spec{images,videos} is included, since dynamic
// creatives can carry many image/video variants each; graphGetAll still
// pages through all ads via paging.next.
const adMetaRows = await graphGetAll(`act_${ACCOUNT}/ads`, {
  fields: "id,name,status,campaign_id,campaign{name},adset_id,adset{name,daily_budget},creative{id,object_type,thumbnail_url,video_id,image_url,title,body,asset_feed_spec{images,videos}}",
  effective_status: AD_STATUSES,
}, "100");
const adMetaById = Object.fromEntries(adMetaRows.map((a) => [a.id, a]));

// ── Ad-level daily insights ─────────────────────────────────────────────────
const adDaily = await graphGetAll(`act_${ACCOUNT}/insights`, {
  fields: "ad_id,spend,impressions,clicks,ctr,cpm,cpc,reach,actions",
  level: "ad",
  time_range: JSON.stringify({ since, until }),
  time_increment: "1",
});

const ads = adDaily
  .filter((r) => r.date_start && r.ad_id)
  .map((r) => {
    const meta = adMetaById[r.ad_id] ?? {};
    return {
      date: r.date_start,
      adId: r.ad_id,
      adName: meta.name ?? r.ad_id,
      status: meta.status ?? "UNKNOWN",
      campaignId: meta.campaign_id ?? "",
      campaignName: meta.campaign?.name ?? "",
      adsetId: meta.adset_id ?? "",
      adsetName: meta.adset?.name ?? "",
      dailyBudget: meta.adset?.daily_budget ? parseInt(meta.adset.daily_budget, 10) / 100 : 0,
      spend: parseFloat(r.spend || "0"),
      impressions: parseInt(r.impressions || "0", 10),
      clicks: parseInt(r.clicks || "0", 10),
      ctr: parseFloat(r.ctr || "0"),
      cpm: parseFloat(r.cpm || "0"),
      cpc: parseFloat(r.cpc || "0"),
      reach: parseInt(r.reach || "0", 10),
      purchases: parseInt(getAction(r.actions, PURCHASE_TYPES), 10) || 0,
    };
  });

// ── Platform breakdown (daily) ──────────────────────────────────────────────
const platformDaily = await graphGetAll(`act_${ACCOUNT}/insights`, {
  fields: "spend,impressions,clicks,actions",
  breakdowns: "publisher_platform",
  time_range: JSON.stringify({ since, until }),
  time_increment: "1",
});

const platforms = platformDaily
  .filter((r) => r.date_start && r.publisher_platform)
  .map((r) => ({
    date: r.date_start,
    platform: r.publisher_platform,
    spend: parseFloat(r.spend || "0"),
    impressions: parseInt(r.impressions || "0", 10),
    clicks: parseInt(r.clicks || "0", 10),
    purchases: parseInt(getAction(r.actions, PURCHASE_TYPES), 10) || 0,
  }));

// ── Upsert into zyvor.db — mirrors scripts/meta-sync.mjs's write shape ─────
const now = new Date().toISOString();
let synced = 0;
let dailyFailed = 0;
for (const r of daily) {
  try {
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
      args: [r.date, brand, r.spend, r.impressions, r.reach, r.clicks, r.ctr, r.purchases, r.roas, now],
    });
    console.error(`[meta-sync-zyvor] ✓ ${r.date}  ₹${r.spend}  purchases=${r.purchases}`);
    synced++;
  } catch (err) {
    dailyFailed++;
    console.error(`[meta-sync-zyvor] ✗ DailyMetric write failed for ${r.date}:`, err instanceof Error ? err.message : err);
  }
}
if (dailyFailed > 0) console.error(`[meta-sync-zyvor] ${dailyFailed} DailyMetric write(s) failed — see above`);

let adRows = 0;
let adFailed = 0;
for (const a of ads) {
  try {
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
        a.campaignId, a.campaignName, a.adsetId, a.adsetName,
        a.spend, a.impressions, a.clicks, a.ctr, a.cpm, a.cpc, a.purchases, a.reach,
        a.dailyBudget, now,
      ],
    });
    adRows++;
  } catch (err) {
    adFailed++;
    console.error(`[meta-sync-zyvor] ✗ MetaAdHealth write failed for ${a.date}/${a.adId}:`, err instanceof Error ? err.message : err);
  }
}
if (adRows > 0) console.error(`[meta-sync-zyvor] ✓ ${adRows} ad-health rows`);
if (adFailed > 0) console.error(`[meta-sync-zyvor] ${adFailed} MetaAdHealth write(s) failed — see above`);

// ── Creative metadata (video/image/carousel type) — one row per ad, static ──
let creativeRows = 0;
let creativeFailed = 0;
for (const a of adMetaRows) {
  const c = a.creative ?? {};
  if (!c.id) continue;
  // Advantage+/dynamic creatives report object_type "SHARE" regardless of the
  // underlying asset — the real signal is which array asset_feed_spec fills.
  // Fall back to the raw object_type only when neither array tells us anything
  // (e.g. plain non-dynamic photo/video ads, which DO set object_type usefully).
  const feedVideos = c.asset_feed_spec?.videos ?? [];
  const feedImages = c.asset_feed_spec?.images ?? [];
  const videoId = c.video_id || feedVideos[0]?.video_id || "";
  const hasImage = !!c.image_url || feedImages.length > 0;
  const effectiveType = videoId ? "VIDEO" : hasImage ? "IMAGE" : (c.object_type || "");
  try {
    await db.execute({
      sql: `INSERT INTO MetaCreative (brand, adId, creativeId, objectType, thumbnailUrl, videoId, imageUrl, title, body, updatedAt)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(brand, adId) DO UPDATE SET
              creativeId   = excluded.creativeId,
              objectType   = excluded.objectType,
              thumbnailUrl = excluded.thumbnailUrl,
              videoId      = excluded.videoId,
              imageUrl     = excluded.imageUrl,
              title        = excluded.title,
              body         = excluded.body,
              updatedAt    = excluded.updatedAt`,
      args: [
        brand, a.id, c.id,
        effectiveType, c.thumbnail_url ?? "", videoId,
        c.image_url ?? "", c.title ?? "", c.body ?? "", now,
      ],
    });
    creativeRows++;
  } catch (err) {
    creativeFailed++;
    console.error(`[meta-sync-zyvor] ✗ MetaCreative write failed for ${a.id}:`, err instanceof Error ? err.message : err);
  }
}
if (creativeRows > 0) console.error(`[meta-sync-zyvor] ✓ ${creativeRows} creative rows`);
if (creativeFailed > 0) console.error(`[meta-sync-zyvor] ${creativeFailed} MetaCreative write(s) failed — see above`);

let platformRows = 0;
let platformFailed = 0;
for (const p of platforms) {
  try {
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
  } catch (err) {
    platformFailed++;
    console.error(`[meta-sync-zyvor] ✗ MetaPlatformInsight write failed for ${p.date}/${p.platform}:`, err instanceof Error ? err.message : err);
  }
}
if (platformRows > 0) console.error(`[meta-sync-zyvor] ✓ ${platformRows} platform-insight rows`);
if (platformFailed > 0) console.error(`[meta-sync-zyvor] ${platformFailed} MetaPlatformInsight write(s) failed — see above`);

mainDb.close();
db.close();
const totalFailed = dailyFailed + adFailed + platformFailed;
console.log(JSON.stringify({ ok: true, results: [{ brand, synced, adRows, platformRows, since, until, failed: totalFailed }] }));
