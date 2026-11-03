#!/usr/bin/env node
// Incremental Shopify + Shipmozo sync for Zyvor. Meant to run every 5 min via
// cron+flock (see crontab). "Incremental" means different things per source:
//  - Shopify: GraphQL query filtered by updated_at > cursor (Setting key
//    zyvor:last_shopify_sync_at), so both new orders AND status changes on
//    existing orders are caught without re-pulling the whole order history
//    every run.
//  - Shipmozo: no bulk "list orders" or "updated since" endpoint exists in
//    the documented v1 API (confirmed 2026-08-15 — see project memory) — the
//    only lever is scope: only poll shipments still in a non-terminal
//    status. That set shrinks as orders resolve, so it's self-limiting
//    without needing a time cursor. Uses a small concurrency pool (not fully
//    serial) so a full sweep stays fast — see app/api/shipmozo/ndr.ts for
//    why serial-with-delay blew past nginx's proxy timeout on this box.
//
// Standalone script (not imported into the Next.js app) — Prisma + raw
// Shipmozo fetch client, same pattern as scripts/sync-zyvor-return-status.mjs.
// Usage: node scripts/sync-zyvor.mjs [--brand zyvor|towish]
// Brand-aware since 2026-09-25 (Towish setup): every credential, the DB file,
// the panel token cache and all Setting keys follow --brand (default zyvor,
// which behaves exactly as before). Towish writes only prisma/towish.db.

import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import { createClient } from "@libsql/client";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const env = {};
for (const line of readFileSync(join(ROOT, ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const brandArgIdx = process.argv.indexOf("--brand");
const BRAND = (brandArgIdx > -1 ? process.argv[brandArgIdx + 1] : process.env.SYNC_BRAND) || "zyvor";
if (BRAND !== "zyvor" && BRAND !== "towish") {
  console.error(`[sync] unknown brand "${BRAND}" — use zyvor or towish`);
  process.exit(1);
}
const P = BRAND.toUpperCase();
const TAG = `sync-${BRAND}`;
const SHOPIFY_DOMAIN = env[`${P}_SHOPIFY_STORE`];
const SHOPIFY_TOKEN_STATIC = env[`${P}_SHOPIFY_ACCESS_TOKEN`];
const SHOPIFY_CLIENT_ID = env[`${P}_SHOPIFY_CLIENT_ID`];
const SHOPIFY_CLIENT_SECRET = env[`${P}_SHOPIFY_CLIENT_SECRET`];

const SM_PUBLIC = env[`${P}_SHIPMOZO_PUBLIC_KEY`];
const SM_PRIVATE = env[`${P}_SHIPMOZO_PRIVATE_KEY`];
const SM_BASE = "https://shipping-api.com/app/api/v1";

// Mirrors app/api/shipmozo/webparex-client.ts (TS, not importable from this
// plain-mjs cron script) — same host, same Bearer-JWT + origin/referer auth,
// same auto-mint/refresh logic and same on-disk token cache file, so a token
// minted by either process (this cron or the Next.js app) is picked up by
// the other without either one running on a stale token.
// Zyvor's panel account is the original unprefixed WEBPAREX_* pair; Towish
// has its own (mirrors app/api/shipmozo/webparex-client.ts PANEL_CREDS).
const WEBPAREX_USERNAME = BRAND === "zyvor" ? env.WEBPAREX_USERNAME : env[`${P}_WEBPAREX_USERNAME`];
const WEBPAREX_PASSWORD = BRAND === "zyvor" ? env.WEBPAREX_PASSWORD : env[`${P}_WEBPAREX_PASSWORD`];
const WEBPAREX_BASE = "https://webparex.in/public/api";
const WEBPAREX_ORIGIN = "https://panel.shipmozo.com";
const WEBPAREX_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const WEBPAREX_LOGIN_ENDPOINT = "/customer/login";
const WEBPAREX_REFRESH_BUFFER_MS = 24 * 3600_000;
const WEBPAREX_MINT_FAILURE_COOLDOWN_MS = 5 * 60_000;
const WEBPAREX_TOKEN_CACHE_PATH = join(ROOT, "prisma", BRAND === "zyvor" ? "webparex-token.json" : `webparex-token-${BRAND}.json`);

let webparexMemToken = null;
let webparexMintPromise = null;
let webparexLastMintFailureAt = 0;
let webparexLastMintFailureMsg = "";

function readWebparexTokenCache() {
  try {
    const parsed = JSON.parse(readFileSync(WEBPAREX_TOKEN_CACHE_PATH, "utf8"));
    return parsed.token || null;
  } catch {
    return null;
  }
}

function writeWebparexTokenCache(token) {
  try {
    const tmp = `${WEBPAREX_TOKEN_CACHE_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify({ token, updatedAt: new Date().toISOString() }));
    renameSync(tmp, WEBPAREX_TOKEN_CACHE_PATH);
  } catch (err) {
    log(`webparex: failed to persist refreshed token to cache file: ${err.message}`);
  }
}

function decodeWebparexJwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1], "base64").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}

async function mintWebparexToken() {
  if (!WEBPAREX_USERNAME || !WEBPAREX_PASSWORD) {
    throw new Error("WEBPAREX_USERNAME/WEBPAREX_PASSWORD not set — cannot auto-mint token");
  }
  const url = new URL(`${WEBPAREX_BASE}${WEBPAREX_LOGIN_ENDPOINT}`);
  url.searchParams.set("from", "WEB");
  url.searchParams.set("_t", String(Date.now()));
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/plain, */*",
      origin: WEBPAREX_ORIGIN,
      referer: `${WEBPAREX_ORIGIN}/`,
      "user-agent": WEBPAREX_USER_AGENT,
    },
    body: JSON.stringify({ username: WEBPAREX_USERNAME, password: WEBPAREX_PASSWORD, requested_from: "WEB" }),
  });
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 30;
    throw new Error(`Webparex login rate limited (retry-after ${retryAfter}s)`);
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`Webparex login returned non-JSON (status ${res.status})`); }
  const token = json.data?.[0]?.token;
  if (json.result !== "1" || !token) {
    throw new Error(`Webparex login failed: ${json.message || `unexpected response shape (status ${res.status})`}`);
  }
  return token;
}

async function refreshWebparexViaLogin() {
  if (webparexMintPromise) return webparexMintPromise;
  if (Date.now() - webparexLastMintFailureAt < WEBPAREX_MINT_FAILURE_COOLDOWN_MS) {
    throw new Error(webparexLastMintFailureMsg || "Webparex login recently failed — cooling down before retrying");
  }
  webparexMintPromise = (async () => {
    try {
      const token = await mintWebparexToken();
      webparexMemToken = token;
      writeWebparexTokenCache(token);
      webparexLastMintFailureAt = 0;
      webparexLastMintFailureMsg = "";
      return token;
    } catch (err) {
      webparexLastMintFailureAt = Date.now();
      webparexLastMintFailureMsg = err.message;
      throw err;
    } finally {
      webparexMintPromise = null;
    }
  })();
  return webparexMintPromise;
}

async function getWebparexToken(opts) {
  const forceRefresh = opts?.forceRefresh ?? false;

  if (!forceRefresh) {
    const candidate = webparexMemToken ?? readWebparexTokenCache() ?? env.WEBPAREX_TOKEN ?? null;
    if (candidate) {
      const exp = decodeWebparexJwtExp(candidate);
      const freshEnough = exp === null || exp * 1000 - Date.now() > WEBPAREX_REFRESH_BUFFER_MS;
      if (freshEnough) {
        webparexMemToken = candidate;
        return candidate;
      }
    }
  }

  try {
    return await refreshWebparexViaLogin();
  } catch (mintErr) {
    const fallback = webparexMemToken ?? readWebparexTokenCache() ?? env.WEBPAREX_TOKEN ?? null;
    const exp = fallback ? decodeWebparexJwtExp(fallback) : null;
    const stillValid = !!fallback && (exp === null || exp * 1000 > Date.now());
    if (stillValid) {
      log(`webparex: auto-refresh failed (${mintErr.message}) — falling back to existing token, expires ${exp ? new Date(exp * 1000).toISOString() : "unknown"}`);
      webparexMemToken = fallback;
      return fallback;
    }
    log(`webparex: auto-refresh failed (${mintErr.message}) and no valid fallback token available`);
    throw new Error(`Webparex token expired and auto-refresh failed: ${mintErr.message}`);
  }
}

function webparexConfigured() {
  return !!(env.WEBPAREX_TOKEN || (WEBPAREX_USERNAME && WEBPAREX_PASSWORD));
}

const DB_PATH = join(ROOT, "prisma", `${BRAND}.db`);
const db = new PrismaClient({ adapter: new PrismaLibSql({ url: `file:${DB_PATH}` }) });
// DailyMetric upserts only — Prisma 7 + libsql adapter generates invalid
// ON CONFLICT SQL for composite PKs (see lib/dailyMetric.ts), so that one
// table goes through the raw libsql client instead, same as meta-sync.mjs.
const libsql = createClient({ url: `file:${DB_PATH}` });

// WAL + busy_timeout — mirrors lib/db.ts's applyPragmas(). This script and
// meta-sync-zyvor.mjs both write zyvor.db on independent cron schedules; WAL
// lets a reader proceed during a write, and busy_timeout makes a blocked
// writer WAIT (up to this many ms) instead of throwing SQLITE_BUSY. Applies
// to both connections this script opens — journal_mode persists in the DB
// file once set, but busy_timeout is per-connection so it must run here too.
const SQLITE_BUSY_TIMEOUT_MS = 5000;
async function applyPragmas() {
  try {
    await db.$executeRawUnsafe("PRAGMA journal_mode=WAL;");
    await db.$executeRawUnsafe(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
    await libsql.execute("PRAGMA journal_mode=WAL;");
    await libsql.execute(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (err) {
    console.error(`[${TAG}] failed to apply PRAGMAs (journal_mode/busy_timeout):`, err instanceof Error ? err.message : err);
  }
}
await applyPragmas();

const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

// ── Shared cross-process rate limiter ───────────────────────────────────────
// Mirrors lib/rateLimiter.ts (TS, not importable from this plain-mjs cron
// script) — same RateLimitBucket table, same SQL, same policy constants, so a
// claim made here and a claim made by the Next.js app both draw from the
// exact same shared budget per (brand, api) instead of two independent
// per-process estimates that could each look fine locally while together
// exceeding webparex/Shipmozo's real cap. Everything this script does is
// background sync/passbook/reconcile, so every call here uses LOW priority —
// it self-throttles well before the budget is exhausted, leaving headroom an
// interactive app action (HIGH) can always claim immediately.
const RL_PRIORITY = { LOW: -5, NORMAL: 0, HIGH: 10 };
const RL_POLICIES = {
  webparex: { capacity: 190, refillPerSec: 190 / 60, reserveFraction: { NORMAL: 0.15, LOW: 0.35 } },
  shipping_api_v1: { capacity: 400, refillPerSec: 400 / 24, reserveFraction: { NORMAL: 0.15, LOW: 0.35 } },
};

function rlPriorityTier(priority) {
  if (priority >= RL_PRIORITY.HIGH) return "HIGH";
  if (priority <= RL_PRIORITY.LOW) return "LOW";
  return "NORMAL";
}

function rlReserveFloor(policy, priority) {
  const tier = rlPriorityTier(priority);
  if (tier === "HIGH") return 0;
  return policy.capacity * (policy.reserveFraction[tier] ?? 0);
}

async function rlEnsureRow(id, capacity) {
  await libsql.execute({
    sql: `INSERT INTO RateLimitBucket (id, tokens, lastRefillEpoch, updatedAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(id) DO NOTHING`,
    args: [id, capacity, Date.now() / 1000],
  });
}

async function rlTryClaim(api, priority) {
  const policy = RL_POLICIES[api];
  const id = `${BRAND}:${api}`;
  await rlEnsureRow(id, policy.capacity);
  const now = Date.now() / 1000;
  const floor = rlReserveFloor(policy, priority);
  const res = await libsql.execute({
    sql: `UPDATE RateLimitBucket
          SET tokens = (MIN(?, tokens + MAX(0, ? - lastRefillEpoch) * ?)) - 1,
              lastRefillEpoch = ?
          WHERE id = ?
            AND (cooldownUntilEpoch IS NULL OR ? >= cooldownUntilEpoch)
            AND (MIN(?, tokens + MAX(0, ? - lastRefillEpoch) * ?)) - 1 >= ?
          RETURNING tokens`,
    args: [policy.capacity, now, policy.refillPerSec, now, id, now, policy.capacity, now, policy.refillPerSec, floor],
  });
  return res.rows.length > 0;
}

async function rlAcquire(api, priority) {
  const policy = RL_POLICIES[api];
  for (;;) {
    if (await rlTryClaim(api, priority)) return;
    const waitMs = Math.min(1000, Math.max(50, Math.round((1 / policy.refillPerSec) * 1000)));
    await new Promise((r) => setTimeout(r, waitMs));
  }
}

// Same defensive header-sync as lib/rateLimiter.ts's noteRateLimitHeaders —
// pulls our belief DOWN to match the server's own reported remaining/
// retry-after, never used as an alternate source of tokens.
async function rlNoteHeaders(api, headers) {
  const policy = RL_POLICIES[api];
  const id = `${BRAND}:${api}`;
  const now = Date.now() / 1000;

  const retryAfter = Number(headers.get("retry-after"));
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    const cooldownUntil = now + retryAfter;
    await libsql.execute({
      sql: `UPDATE RateLimitBucket SET cooldownUntilEpoch = ?
            WHERE id = ? AND (cooldownUntilEpoch IS NULL OR ? > cooldownUntilEpoch)`,
      args: [cooldownUntil, id, cooldownUntil],
    });
  }

  const remaining = Number(headers.get("x-ratelimit-remaining"));
  if (Number.isFinite(remaining) && remaining < policy.capacity * 0.15) {
    await rlEnsureRow(id, policy.capacity);
    await libsql.execute({
      sql: `UPDATE RateLimitBucket
            SET tokens = MIN(MIN(?, tokens + MAX(0, ? - lastRefillEpoch) * ?), ?),
                lastRefillEpoch = ?
            WHERE id = ?`,
      args: [policy.capacity, now, policy.refillPerSec, remaining, now, id],
    });
  }
}

function toISTDate(iso) {
  const d = new Date(iso);
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

// Mirrors app/api/shipmozo/status.ts exactly — RTO check MUST come before
// the delivered check ("RTO Delivered" contains "delivered" as a substring).
const RTO_STATUSES = ["rto", "return to origin", "rto initiated", "rto delivered", "rto in transit"];
const DELIVERED_STATUSES = ["delivered"];
function normalizeStatus(raw) {
  if (!raw) return "pending";
  const lower = raw.toLowerCase();
  if (RTO_STATUSES.some((s) => lower.includes(s))) return "rto";
  if (DELIVERED_STATUSES.some((s) => lower === s)) return "delivered";
  if (lower.includes("out for delivery") || lower.includes("out_for_delivery")) return "out_for_delivery";
  if (lower.includes("transit")) return "in_transit";
  if (lower.includes("pickup pending") || lower === "scheduled") return "pickup_scheduled";
  if (lower.includes("pickup scheduled") || lower.includes("pickup_scheduled")) return "pickup_scheduled";
  // "picked" alone misses "Pickup Completed" — see app/api/shipmozo/status.ts
  // for the full explanation (this file is a standalone mirror, kept in sync).
  if (lower.includes("picked") || lower.includes("pickup") || lower.includes("rider assigned")) return "picked_up";
  if (lower.includes("cancel")) return "cancelled";
  return lower.replace(/\s+/g, "_");
}

async function smGet(path) {
  await rlAcquire("shipping_api_v1", RL_PRIORITY.LOW);
  const res = await fetch(`${SM_BASE}${path}`, {
    method: "GET",
    headers: { "Content-Type": "application/json", "public-key": SM_PUBLIC, "private-key": SM_PRIVATE },
  });
  await rlNoteHeaders("shipping_api_v1", res.headers);
  // Confirmed live 2026-08-15: Shipmozo is Cloudflare-fronted and rate-limits
  // at 500 requests per ~24-30s rolling window (x-ratelimit-limit/-remaining/
  // retry-after headers), shared across ALL callers using this key pair —
  // this script, the app, everything (see the shared RateLimitBucket claim
  // above — that's now the real gate; this 429 handling is a safety net for
  // whatever slips through, e.g. clock skew or another untracked caller). A
  // 429 comes back as an HTML page, not JSON, so it must be detected before
  // attempting res.json().
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 5;
    const err = new Error(`rate_limited (retry-after ${retryAfter}s)`);
    err.rateLimited = true;
    err.retryAfter = retryAfter;
    throw err;
  }
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`non-JSON response (status ${res.status}): ${text.slice(0, 200)}`);
  }
}

// Safety-net cooldown for whatever the shared bucket claim didn't prevent —
// the real cross-process pacing now lives in rlAcquire/rlNoteHeaders above.
let smCooldownUntil = 0;
async function smGetThrottled(path) {
  const wait = smCooldownUntil - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  try {
    return await smGet(path);
  } catch (err) {
    if (err.rateLimited) {
      smCooldownUntil = Date.now() + err.retryAfter * 1000;
      log(`shipmozo: rate limited — cooling down ${err.retryAfter}s`);
    }
    throw err;
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  async function runner() {
    while (next < items.length) {
      const i = next++;
      results[i] = await worker(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner));
  return results;
}

// ── Shopify auth ─────────────────────────────────────────────────────────
async function getShopifyToken() {
  if (SHOPIFY_TOKEN_STATIC) return SHOPIFY_TOKEN_STATIC;
  if (!SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET) return null;
  const res = await fetch(`https://${SHOPIFY_DOMAIN}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: SHOPIFY_CLIENT_ID, client_secret: SHOPIFY_CLIENT_SECRET }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) { log("shopify: token mint failed", JSON.stringify(data).slice(0, 300)); return null; }
  return data.access_token;
}

// ── Stage 1: Shopify orders, incremental via updated_at cursor ─────────────
async function syncShopify() {
  if (!SHOPIFY_DOMAIN) { log("shopify: not configured, skipping"); return { synced: 0 }; }
  const token = await getShopifyToken();
  if (!token) { log("shopify: no token, skipping"); return { synced: 0 }; }

  const cursorRow = await db.setting.findUnique({ where: { key: `${BRAND}:last_shopify_sync_at` } });
  const since = cursorRow?.value || new Date(Date.now() - 90 * 86400000).toISOString();
  const runStartedAt = new Date().toISOString(); // cursor for NEXT run — captured before fetching, so nothing updated mid-run is missed

  const edges = [];
  let cursor = null;
  do {
    const afterClause = cursor ? `, after: "${cursor}"` : "";
    const gql = `{
      orders(first: 250, query: "updated_at:>${since}"${afterClause}) {
        pageInfo { hasNextPage endCursor }
        edges { node {
          id name createdAt cancelledAt phone email tags
          totalPriceSet { shopMoney { amount } }
          displayFinancialStatus displayFulfillmentStatus
          customer { firstName lastName phone email }
          shippingAddress { phone }
          lineItems(first: 20) { edges { node { id title quantity sku product { id } variant { id title } discountedUnitPriceSet { shopMoney { amount } } } } }
          refunds(first: 20) {
            id createdAt
            refundLineItems(first: 50) { edges { node { quantity lineItem { id } } } }
          }
        } }
      }
    }`;
    const res = await fetch(`https://${SHOPIFY_DOMAIN}/admin/api/2024-01/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql }),
    });
    const data = await res.json();
    const ordersData = data?.data?.orders;
    if (!ordersData) { log("shopify: bad response", JSON.stringify(data).slice(0, 300)); break; }
    edges.push(...ordersData.edges);
    cursor = ordersData.pageInfo?.hasNextPage ? ordersData.pageInfo.endCursor : null;
  } while (cursor);

  for (const e of edges) {
    const node = e.node;
    const customer = node.customer;
    const lineItems = node.lineItems.edges;

    // Identity lookup for refund line items below — a RefundLineItem only
    // references lineItem.id, not the product/variant directly.
    const lineItemById = new Map(lineItems.map((li) => [li.node.id, li.node]));

    const order = {
      id: node.id,
      name: node.name,
      createdAt: node.createdAt,
      cancelledAt: node.cancelledAt || null,
      customerName: customer ? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() : "Guest",
      totalPrice: parseFloat(node.totalPriceSet.shopMoney.amount),
      financialStatus: node.displayFinancialStatus,
      fulfillmentStatus: node.displayFulfillmentStatus,
      // shippingAddress.phone is a real 3rd source, distinct from the
      // top-level order/customer contact phone — confirmed live 2026-09-16
      // (order #2671: order.phone and customer.phone both null, but
      // shippingAddress.phone had a real number) — some checkout flows only
      // ever populate the delivery address's phone, not the contact one.
      phone: node.phone || customer?.phone || node.shippingAddress?.phone || null,
      email: node.email || customer?.email || null,
      tags: JSON.stringify(node.tags ?? []),
      lineItemCount: lineItems.reduce((s, li) => s + li.node.quantity, 0),
      lineItems: lineItems.map((li) => ({
        title: li.node.title,
        quantity: li.node.quantity,
        productId: li.node.product?.id ? li.node.product.id.split("/").pop() : undefined,
        variantId: li.node.variant?.id ? li.node.variant.id.split("/").pop() : undefined,
        variantTitle: li.node.variant?.title && li.node.variant.title !== "Default Title" ? li.node.variant.title : undefined,
        sku: li.node.sku || undefined,
        // Per-unit price actually charged (post line-discount), not the pre-discount original.
        price: li.node.discountedUnitPriceSet?.shopMoney?.amount != null ? parseFloat(li.node.discountedUnitPriceSet.shopMoney.amount) : null,
      })),
    };
    await db.order.upsert({
      where: { id: order.id },
      create: {
        id: order.id, name: order.name, brand: BRAND, createdAt: new Date(order.createdAt),
        cancelledAt: order.cancelledAt ? new Date(order.cancelledAt) : null,
        customerName: order.customerName, totalPrice: order.totalPrice,
        financialStatus: order.financialStatus, fulfillmentStatus: order.fulfillmentStatus,
        phone: order.phone, email: order.email, tags: order.tags,
        lineItemCount: order.lineItemCount, lineItems: JSON.stringify(order.lineItems),
      },
      update: {
        brand: BRAND, financialStatus: order.financialStatus, fulfillmentStatus: order.fulfillmentStatus,
        cancelledAt: order.cancelledAt ? new Date(order.cancelledAt) : null,
        phone: order.phone ?? undefined, email: order.email ?? undefined, tags: order.tags,
        lineItemCount: order.lineItemCount, lineItems: JSON.stringify(order.lineItems), totalPrice: order.totalPrice,
      },
    });

    // RefundLineItem rows — dated by the REFUND's own createdAt, not the
    // order's. See the model comment in schema.prisma: Shopify's
    // net_items_sold nets a refund against the queried date range ONLY if
    // the refund itself happened within that range, independent of when the
    // parent order was placed or its cancellation status. Any refund (VOID
    // or REFUND transaction kind — irrelevant) nets; verified live.
    for (const r of node.refunds ?? []) {
      if (!r.id || !r.createdAt) continue;
      for (const rli of r.refundLineItems?.edges ?? []) {
        const li = lineItemById.get(rli.node.lineItem?.id);
        if (!li) continue;
        // "" (not null) for no-variant products — SQLite treats NULL as
        // distinct-per-row in a unique index, which would defeat dedup on
        // re-sync (the where clause below would never match a stored NULL).
        const variantId = li.variant?.id ? li.variant.id.split("/").pop() : "";
        const variantTitle = li.variant?.title && li.variant.title !== "Default Title" ? li.variant.title : null;
        await db.refundLineItem.upsert({
          where: {
            brand_refundId_orderId_variantId_productTitle: {
              brand: BRAND, refundId: r.id, orderId: order.id,
              variantId, productTitle: li.title,
            },
          },
          create: {
            brand: BRAND, orderId: order.id, refundId: r.id, refundDate: new Date(r.createdAt),
            productTitle: li.title, variantId, variantTitle, quantity: rli.node.quantity,
          },
          update: { refundDate: new Date(r.createdAt), quantity: rli.node.quantity },
        });
      }
    }
  }

  await db.setting.upsert({
    where: { key: `${BRAND}:last_shopify_sync_at` },
    update: { value: runStartedAt },
    create: { key: `${BRAND}:last_shopify_sync_at`, value: runStartedAt },
  });
  log(`shopify: ${edges.length} orders upserted (since ${since})`);
  return { synced: edges.length };
}

// ── Stage 2: recompute DailyMetric from all orders (local, no external calls) ─
async function recomputeDailyMetrics() {
  const orders = await db.order.findMany({ where: { id: { startsWith: "gid://" }, brand: BRAND } });
  const byDate = {};
  for (const o of orders) {
    const d = toISTDate(o.createdAt.toISOString());
    if (!byDate[d]) byDate[d] = { orders: 0, revenue: 0, quantity: 0 };
    byDate[d].orders++;
    byDate[d].revenue += o.totalPrice;
    byDate[d].quantity += o.lineItemCount;
  }
  const now = new Date().toISOString();
  let failed = 0;
  for (const [date, { orders: cnt, revenue, quantity }] of Object.entries(byDate)) {
    try {
      await libsql.execute({
        sql: `INSERT INTO DailyMetric
                (date, brand, metaSpend, impressions, clicks, ctr, purchases, roas,
                 shopifyOrders, shopifyRevenue, shopifyQuantity, updatedAt)
              VALUES (?, ?, 0, 0, 0, 0, 0, 0, ?, ?, ?, ?)
              ON CONFLICT(date, brand) DO UPDATE SET
                shopifyOrders   = excluded.shopifyOrders,
                shopifyRevenue  = excluded.shopifyRevenue,
                shopifyQuantity = excluded.shopifyQuantity,
                updatedAt       = excluded.updatedAt`,
        args: [date, BRAND, cnt, revenue, quantity, now],
      });
    } catch (err) {
      failed++;
      log(`metrics: write failed for ${date}:`, err instanceof Error ? err.message : err);
    }
  }
  log(`metrics: recomputed ${Object.keys(byDate).length} days${failed ? ` (${failed} failed)` : ""}`);
}

// ── Stage 3: import newly-seen Shopify orders as Shipment rows ─────────────
// Mirrors app/api/shipmozo/fetch-orders/route.ts exactly (candidate-prefix
// matching against get-order-detail, same fulfilled-order skip rule).
async function importNewShipments() {
  const prefixRow = await db.setting.findUnique({ where: { key: `${BRAND}:shipmozo_order_prefix` } });
  let orderPrefix = prefixRow?.value?.trim() ?? "";

  const [orders, existing] = await Promise.all([
    db.order.findMany({ where: { brand: BRAND }, orderBy: { createdAt: "desc" } }),
    db.shipment.findMany({ where: { brand: BRAND, provider: "shipmozo" }, select: { shopifyOrderName: true } }),
  ]);
  const existingNames = new Set(existing.map((s) => s.shopifyOrderName).filter(Boolean));
  const toImport = orders.filter((o) => !existingNames.has(o.name) && o.fulfillmentStatus !== "fulfilled");
  if (toImport.length === 0) { log("shipments: no new orders to import"); return { imported: 0, enriched: 0 }; }

  let imported = 0, enriched = 0;
  for (const order of toImport) {
    const num = order.name.replace(/^(?:#|ZYV-)/, "");
    const candidates = [...(orderPrefix ? [`${orderPrefix}${num}`] : []), order.name, num];
    let detail = null, resolvedOrderId = null;
    for (const candidate of candidates) {
      const resp = await smGetThrottled(`/get-order-detail/${encodeURIComponent(candidate)}`);
      if (resp.result === "1" && Array.isArray(resp.data) && resp.data.length > 0) {
        detail = resp.data[0];
        resolvedOrderId = detail.order_id ?? candidate;
        if (!orderPrefix && resolvedOrderId.endsWith(num) && resolvedOrderId.length > num.length) {
          orderPrefix = resolvedOrderId.slice(0, resolvedOrderId.length - num.length);
          await db.setting.upsert({
            where: { key: `${BRAND}:shipmozo_order_prefix` },
            update: { value: orderPrefix },
            create: { key: `${BRAND}:shipmozo_order_prefix`, value: orderPrefix },
          });
        }
        break;
      }
    }
    const awbNumber = detail?.shipping_details?.awb_number ?? null;
    const courier = detail?.shipping_details?.courier_company ?? null;
    const lrNumber = detail?.shipping_details?.lr_number ?? null;
    const status = detail?.order_status ? normalizeStatus(detail.order_status) : "pending";
    const paymentType = detail?.payment_type?.toUpperCase() ?? (order.financialStatus === "paid" ? "PREPAID" : null);
    const shippingCost = detail?.total_shipping_charges != null ? Number(detail.total_shipping_charges) : null;
    // "Amount to actually collect from the customer" — 0 for prepaid orders,
    // the order total for COD (confirmed live 2026-09-15). Was never mapped
    // here despite always being present on this response — every read site
    // already gates on paymentType === "COD" before showing it, so storing
    // it unconditionally (including the 0 for prepaid) is safe and simpler
    // than re-deriving that gate here.
    const codAmount = detail?.collectable_amount != null ? Number(detail.collectable_amount) : null;
    await db.shipment.create({
      data: {
        brand: BRAND, provider: "shipmozo", shopifyOrderName: order.name, orderDate: order.createdAt,
        orderId: resolvedOrderId, referenceId: resolvedOrderId, awbNumber, courier, lrNumber, status, paymentType,
        shippingCost, codAmount, pickupScheduled: ["pickup_scheduled", "picked_up"].includes(status), lastSynced: detail ? new Date() : null,
      },
    });
    imported++;
    if (detail) enriched++;
  }
  log(`shipments: imported ${imported} (${enriched} enriched)`);
  return { imported, enriched };
}

// ── Stage 4: refresh status for active (non-terminal) shipments ────────────
// "return_to_origin" is NOT a valid terminal status — it's a stale fallback
// value normalizeStatus() used to produce for "Return To Origin" raw text
// before RTO_STATUSES included that phrase (fixed 2026-08-15). Any row still
// carrying it is frozen mid-transit data from before the fix; skipping it
// here would freeze it forever. Must keep re-tracking until it reclassifies.
const SKIP_STATUSES = ["delivered", "rto", "cancelled"];
const TRACK_CONCURRENCY = 6;

// Adaptive polling — replaces "poll every non-terminal shipment every 5 min"
// (flat ~243/cycle, doesn't scale) with a per-shipment schedule keyed off
// status + how long it's sat unchanged. Two tiers:
//  - ALWAYS_FREQUENT: time-sensitive or still-settling statuses that never
//    back off, no matter how many polls come back unchanged — losing
//    freshness here (an NDR order, a parcel out for delivery) is the thing
//    this optimization must not do.
//  - everything else (in_transit, "pending", and any unrecognized raw
//    fallback string) is backoff-eligible: starts at the low end of its
//    range and stretches out the longer it sits with no status change,
//    resetting to the low end the moment status actually moves.
// A shipment with no polling history yet (nextPollDueAt/lastPolledAt both
// null — either brand-new or pre-migration) is always due immediately, so
// this bootstraps cleanly with zero backfill: first cron tick after deploy
// behaves like today (polls everything once), then schedules diverge.
const ALWAYS_FREQUENT_MINUTES = {
  pickup_scheduled: 7,  // AWB just assigned, courier hasn't picked up yet
  picked_up: 10,        // picked up, not yet showing in_transit scans
  out_for_delivery: 4,  // time-sensitive — delivery attempt can resolve any minute
  undelivered: 5,       // NDR-relevant — customer/ops action may be pending
  pending: 5,           // no status text back yet at all — resolve ASAP
};
// in_transit (and any unrecognized fallback status) ladder: 20 -> 30 -> 45 -> 60 min,
// advancing one tier every BACKOFF_STREAK_STEP consecutive no-change polls.
const BACKOFF_LADDER_MINUTES = [20, 30, 45, 60];
const BACKOFF_STREAK_STEP = 3;
const FAILURE_RETRY_MINUTES = 10; // don't hammer a broken AWB every single 5-min tick
// Circuit breaker: a shipment whose track-order call fails 10 CONSECUTIVE
// times (~100 min of retries at FAILURE_RETRY_MINUTES) is almost certainly a
// permanently bad AWB, not a transient blip — found live via a shipment that
// failed every single 5-min cycle forever with zero chance of resolving.
// trackingBroken excludes it from the polling query entirely; someone has to
// investigate and clear the flag manually (see Confirmed Shipment / Shipments
// tab's Tracking Broken filter) rather than it silently burning API calls
// forever.
const TRACKING_FAILURE_THRESHOLD = 10;

function computeNextPollMinutes(status, noChangeStreak) {
  if (status in ALWAYS_FREQUENT_MINUTES) return ALWAYS_FREQUENT_MINUTES[status];
  const tier = Math.min(Math.floor(noChangeStreak / BACKOFF_STREAK_STEP), BACKOFF_LADDER_MINUTES.length - 1);
  return BACKOFF_LADDER_MINUTES[tier];
}

// Bump the consecutive-failure counter and, past TRACKING_FAILURE_THRESHOLD,
// flip trackingBroken so this shipment drops out of the polling query below.
function failureUpdateData(s, now) {
  const trackingFailedCount = s.trackingFailedCount + 1;
  const trackingBroken = trackingFailedCount >= TRACKING_FAILURE_THRESHOLD;
  return {
    lastPolledAt: now,
    nextPollDueAt: new Date(now.getTime() + FAILURE_RETRY_MINUTES * 60_000),
    trackingFailedCount,
    trackingBroken,
  };
}

async function syncActiveShipments() {
  const now = new Date();
  const scopeWhere = { brand: BRAND, provider: "shipmozo", awbNumber: { not: null }, status: { notIn: SKIP_STATUSES }, trackingBroken: false };
  const eligible = await db.shipment.count({ where: scopeWhere });
  const shipments = await db.shipment.findMany({
    where: {
      ...scopeWhere,
      OR: [{ nextPollDueAt: null }, { nextPollDueAt: { lte: now } }],
    },
  });
  if (shipments.length === 0) { log(`shipmozo: 0/${eligible} due for polling`); return { eligible, checked: 0, updated: 0, failed: 0 }; }

  let updated = 0, failed = 0, brokenNow = 0;
  await mapLimit(shipments, TRACK_CONCURRENCY, async (s) => {
    try {
      const track = await smGetThrottled(`/track-order?awb_number=${encodeURIComponent(s.awbNumber)}`);
      if (track.result !== "1" || !track.data) {
        failed++;
        // Data-less response, not a hard error — still push the retry window
        // out so a broken/unrecognized AWB doesn't get hammered every tick.
        const data = failureUpdateData(s, now);
        if (data.trackingBroken) brokenNow++;
        await db.shipment.update({ where: { id: s.id }, data });
        return;
      }
      const d = track.data;
      // current_status text can genericize to "In-Transit"/"Undelivered"/
      // "Out For Delivery" etc. even while a shipment is on its RTO leg —
      // rto_awb_number is Shipmozo's real "this order is RTO" flag,
      // independent of whatever generic label the latest scan shows. Found
      // 2026-08-17: 71 shipments were silently missing from RTO Deductions
      // because normalizeStatus(current_status) alone missed this.
      const hasRtoFlag = !!(d.rto_awb_number && String(d.rto_awb_number).trim());
      const status = hasRtoFlag ? "rto" : (normalizeStatus(d.current_status) || s.status);
      const rawLower = (d.current_status ?? "").toLowerCase();
      const rtoDelivered = rawLower.includes("rto") && rawLower.includes("delivered");
      const statusTime = d.status_time ? new Date(d.status_time) : null;
      const changed = status !== s.status;
      // Reset the streak the moment status actually moves — that's the
      // "reset to frequent when a change is detected" requirement. Otherwise
      // extend it, which is what walks in_transit up the backoff ladder.
      const noChangeStreak = changed ? 0 : s.pollNoChangeStreak + 1;
      const nextPollMinutes = computeNextPollMinutes(status, noChangeStreak);
      await db.shipment.update({
        where: { id: s.id },
        data: {
          status,
          courier: d.courier ?? s.courier,
          rtoDelivered,
          expectedDelivery: d.expected_delivery_date ? new Date(d.expected_delivery_date) : s.expectedDelivery,
          lastSynced: now,
          statusUpdatedAt: statusTime ?? (changed ? now : s.statusUpdatedAt),
          lastPolledAt: now,
          lastStatusChangeAt: changed ? now : s.lastStatusChangeAt,
          pollNoChangeStreak: noChangeStreak,
          nextPollDueAt: new Date(now.getTime() + nextPollMinutes * 60_000),
          // A successful poll resets the circuit breaker — only CONSECUTIVE
          // failures should ever trip it.
          trackingFailedCount: 0,
        },
      });
      if (changed) updated++;
    } catch (err) {
      log(`shipmozo: track-order failed for AWB ${s.awbNumber}:`, err instanceof Error ? err.message : err);
      failed++;
      const data = failureUpdateData(s, now);
      if (data.trackingBroken) brokenNow++;
      await db.shipment.update({ where: { id: s.id }, data })
        .catch(() => {}); // best-effort — don't let a scheduling write mask the original error
    }
  });
  if (brokenNow > 0) log(`shipmozo: ${brokenNow} shipment(s) hit ${TRACKING_FAILURE_THRESHOLD} consecutive track-order failures — flagged trackingBroken, excluded from further polling`);
  log(`shipmozo: ${shipments.length}/${eligible} due, polled ${shipments.length}, ${updated} status changes, ${failed} failed`);
  return { eligible, checked: shipments.length, updated, failed };
}

// ── Stage 5: webparex passbook (real wallet ledger) ─────────────────────────
// The three narrations the P&L consumes directly. Everything else lands in
// OTHER — narration is kept verbatim on the row so OTHER can still be broken
// out by report, never silently lumped. Full distinct-narration list found
// live 2026-08-15: "Order Shipping amount Deducted", "Order RTO amount
// Deducted", "Order Cancel amount Received" (the three below), plus "Wallet
// Recharged", "Courier Weight shipping amount Deducted", "Courier Weight
// Shipping Amount refund", "Courier Weight RTO amount Deducted", "Order Rto
// Amount Refund" — all OTHER for now (weight-adjustment ones are shipping-
// related but not explicitly named in scope; revisit if they should fold
// into FORWARD_SHIPPING/RTO_SHIPPING).
function categorizeNarration(narration) {
  if (narration === "Order Shipping amount Deducted") return "FORWARD_SHIPPING";
  if (narration === "Order RTO amount Deducted") return "RTO_SHIPPING";
  if (narration === "Order Cancel amount Received") return "CANCEL_REFUND";
  return "OTHER";
}

// webparex's created_at is IST wall-clock text ("15 Aug 2026, 08:15 PM"), no
// timezone marker. Parse the components as IST, then subtract the 5:30
// offset to get the true UTC instant Prisma stores.
function parsePassbookDate(s) {
  const m = /^(\d{1,2}) (\w{3}) (\d{4}), (\d{1,2}):(\d{2}) (AM|PM)$/.exec(s ?? "");
  if (!m) return null;
  const months = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const [, day, mon, year, hourStr, min, ampm] = m;
  let hour = Number(hourStr) % 12;
  if (ampm === "PM") hour += 12;
  const utcMs = Date.UTC(Number(year), months[mon], Number(day), hour, Number(min)) - 5.5 * 3600 * 1000;
  return new Date(utcMs);
}

// webparex.in rate-limits at 240 req per rolling window (x-ratelimit-* headers,
// confirmed live 2026-08-15) — a different host/budget from Shipmozo's
// shipping-api.com 500req/30s. 429 body is valid JSON ({"message":"Too Many
// Attempts."}) but has no `result` field, so it must be caught before the
// generic bad-response check swallows it.
async function webparexGet(path, attempt = 0) {
  const token = await getWebparexToken();
  await rlAcquire("webparex", RL_PRIORITY.LOW);
  const res = await fetch(`${WEBPAREX_BASE}${path}`, {
    headers: {
      accept: "application/json, text/plain, */*",
      authorization: `Bearer ${token}`,
      origin: WEBPAREX_ORIGIN,
      referer: `${WEBPAREX_ORIGIN}/`,
      "user-agent": WEBPAREX_USER_AGENT,
    },
  });
  await rlNoteHeaders("webparex", res.headers);
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 30;
    const err = new Error(`webparex: rate limited (retry-after ${retryAfter}s)`);
    err.rateLimited = true;
    err.retryAfter = retryAfter;
    throw err;
  }
  if (res.status === 401) {
    if (attempt === 0) {
      await getWebparexToken({ forceRefresh: true });
      return webparexGet(path, attempt + 1);
    }
    throw new Error("webparex: token expired — auto-refresh retry also failed (401 again)");
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`webparex: non-JSON response (status ${res.status})`); }
  if (json.status === "INVALID_CREDENTIALS") {
    if (attempt === 0) {
      await getWebparexToken({ forceRefresh: true });
      return webparexGet(path, attempt + 1);
    }
    throw new Error("webparex: token expired — auto-refresh retry also failed (INVALID_CREDENTIALS again)");
  }
  return json;
}

async function webparexGetThrottled(path) {
  try {
    return await webparexGet(path);
  } catch (err) {
    if (err.rateLimited) {
      log(`webparex: rate limited — waiting ${err.retryAfter}s`);
      await new Promise((r) => setTimeout(r, err.retryAfter * 1000));
      return webparexGet(path);
    }
    throw err;
  }
}

const PASSBOOK_SYNC_MIN_GAP_MS = 25 * 60 * 1000; // spec asks ~30min cadence; this cron runs every 5min

async function syncPassbook() {
  if (!webparexConfigured()) { log("passbook: WEBPAREX_TOKEN / WEBPAREX_USERNAME+PASSWORD not configured, skipping"); return { synced: 0, skipped: "no_token" }; }

  const lastRunRow = await db.setting.findUnique({ where: { key: `${BRAND}:last_passbook_sync_run_at` } });
  if (lastRunRow && Date.now() - new Date(lastRunRow.value).getTime() < PASSBOOK_SYNC_MIN_GAP_MS) {
    return { synced: 0, skipped: "cadence" };
  }

  const cursorRow = await db.setting.findUnique({ where: { key: `${BRAND}:last_passbook_txn_date` } });
  // 3-day lookback buffer past the last known txn date — webparex can post
  // entries slightly out of created_at order, so re-scan a small window
  // instead of trusting the cursor to the minute. Upsert is idempotent.
  const fromDate = cursorRow
    ? toISTDate(new Date(new Date(cursorRow.value).getTime() - 3 * 86400_000).toISOString())
    : "2026-01-01"; // no prior cursor: pull everything webparex has (first-ever run)
  const toDateStr = toISTDate(new Date().toISOString());

  let page = 1, totalPages = 1, synced = 0, maxTxnDate = cursorRow ? new Date(cursorRow.value) : null, gotValidResponse = false;
  const distinctNarrations = new Set();
  do {
    const url = `/customer/passbook?page=${page}&date=${fromDate}+to+${toDateStr}&from=WEB`;
    const resp = await webparexGetThrottled(url);
    if (resp.result !== "1" || !Array.isArray(resp.data)) { log("passbook: bad response", JSON.stringify(resp).slice(0, 300)); break; }
    gotValidResponse = true;
    totalPages = resp.total_pages ?? 1;

    let pageHadNewRows = false;
    for (const row of resp.data) {
      distinctNarrations.add(row.narration);
      const txnDate = parsePassbookDate(row.created_at);
      if (!txnDate) { log(`passbook: unparseable created_at "${row.created_at}" on id ${row.id}, skipping`); continue; }
      const amount = Math.abs(Number(row.amount)) * (row.type === "DEBIT" ? -1 : 1);
      const existing = await db.walletTransaction.findUnique({ where: { brand_passbookId: { brand: BRAND, passbookId: row.id } } });
      if (!existing) pageHadNewRows = true;
      await db.walletTransaction.upsert({
        where: { brand_passbookId: { brand: BRAND, passbookId: row.id } },
        create: {
          brand: BRAND, passbookId: row.id, txnDate,
          orderId: row.order_id || null, awb: row.awb_number || null,
          narration: row.narration, category: categorizeNarration(row.narration),
          type: row.type, amount, balance: row.balance != null ? Number(row.balance) : null,
          raw: JSON.stringify(row),
        },
        update: {
          txnDate, orderId: row.order_id || null, awb: row.awb_number || null,
          narration: row.narration, category: categorizeNarration(row.narration),
          type: row.type, amount, balance: row.balance != null ? Number(row.balance) : null,
          raw: JSON.stringify(row),
        },
      });
      synced++;
      if (!maxTxnDate || txnDate > maxTxnDate) maxTxnDate = txnDate;
    }
    page++;
    // Rows arrive newest-first; once a page contributes nothing new, older
    // pages behind it are already fully synced — stop paginating.
    if (!pageHadNewRows && page > 1) break;
  } while (page <= totalPages);

  // Only stamp the cadence cursor on a run that actually reached webparex —
  // a rate-limit/error bail-out (gotValidResponse false) must not block the
  // next attempt for another 25min.
  if (gotValidResponse) {
    await db.setting.upsert({
      where: { key: `${BRAND}:last_passbook_sync_run_at` },
      update: { value: new Date().toISOString() },
      create: { key: `${BRAND}:last_passbook_sync_run_at`, value: new Date().toISOString() },
    });
  }
  if (maxTxnDate) {
    await db.setting.upsert({
      where: { key: `${BRAND}:last_passbook_txn_date` },
      update: { value: maxTxnDate.toISOString() },
      create: { key: `${BRAND}:last_passbook_txn_date`, value: maxTxnDate.toISOString() },
    });
  }
  log(`passbook: ${synced} rows upserted (${fromDate} to ${toDateStr}), narrations seen: ${[...distinctNarrations].join(" | ")}`);
  return { synced, distinctNarrations: [...distinctNarrations] };
}

// ── Stage 6: pickup-pending reconcile (background keep-fresh for Print
// Labels / Order Management) ────────────────────────────────────────────────
// Was previously done live on every GET of order-management/list — a
// webparex call on plain page load, every load, forever. Moved here so the
// UI can go DB-first (see app/api/shipmozo/order-management/list/route.ts):
// this background job keeps the DB current, the route just reads it, and an
// explicit Refresh button is the only remaining path that calls webparex
// synchronously (HIGH priority, since that's an interactive user action).
// Mirrors fetchAllPickupPendingRows/reconcilePickupPendingToDb in
// app/api/shipmozo/print-labels.ts (TS, not importable from this plain-mjs
// script) — same endpoint/params/upsert logic.
const WEBPAREX_ORDERS_ENDPOINT = "/customer/orders";
const PICKUP_PENDING_PARAMS = {
  type: "DOM",
  order_status: "SCHEDULED",
  webparex_status: "PICKUP_PENDING",
  order_by: "created_at",
  order_process: "FORWARD",
  no_warehouse: "false",
  from: "WEB",
};
const PICKUP_PENDING_LAST_RUN_KEY = `${BRAND}:pickup-pending-reconcile:last-run-at`;

async function syncPickupPendingReconcile() {
  if (!webparexConfigured()) return { updated: 0, skipped: "no_token" };
  const dateTo = toISTDate(new Date().toISOString());
  const dateFrom = toISTDate(new Date(Date.now() - 31 * 86400_000).toISOString());

  const rows = [];
  let page = 1, totalPages = 1;
  const MAX_PAGES = 50;
  do {
    const params = new URLSearchParams({ ...PICKUP_PENDING_PARAMS, date: `${dateFrom} to ${dateTo}`, page: String(page) });
    const resp = await webparexGetThrottled(`${WEBPAREX_ORDERS_ENDPOINT}?${params.toString()}`);
    const pageRows = resp.data ?? [];
    rows.push(...pageRows);
    totalPages = resp.total_pages ?? 1;
    if (!resp.next_page_url || page >= totalPages) break;
    page++;
  } while (page <= MAX_PAGES);

  let updated = 0;
  const unmatched = [];
  for (const row of rows) {
    if (!row.awb_number || (!row.order_id && !row.ref_order_id)) continue; // not actually printable yet
    const data = {
      status: "pickup_scheduled",
      pickupScheduled: true,
      awbNumber: row.awb_number,
      courier: row.courier || undefined,
      shimozoInternalId: row.id || undefined,
      // Pickup warehouse, for the Print Labels warehouse filter.
      warehouseId: row.warehouse_detail?.id ? String(row.warehouse_detail.id) : undefined,
    };
    let count = 0;
    if (row.order_id) {
      count = (await db.shipment.updateMany({ where: { brand: BRAND, provider: "shipmozo", orderId: row.order_id }, data })).count;
    }
    if (count === 0 && row.ref_order_id) {
      count = (await db.shipment.updateMany({ where: { brand: BRAND, provider: "shipmozo", shopifyOrderName: row.ref_order_id }, data })).count;
    }
    if (count > 0) updated += count;
    else if (row.ref_order_id) unmatched.push(row.ref_order_id);
  }

  await db.setting.upsert({
    where: { key: PICKUP_PENDING_LAST_RUN_KEY },
    update: { value: new Date().toISOString() },
    create: { key: PICKUP_PENDING_LAST_RUN_KEY, value: new Date().toISOString() },
  });

  if (unmatched.length) log(`pickup-pending reconcile: ${unmatched.length} unmatched ref_order_id(s): ${unmatched.slice(0, 10).join(", ")}`);
  log(`pickup-pending reconcile: ${rows.length} rows fetched, ${updated} shipment(s) updated`);
  return { fetched: rows.length, updated, unmatched: unmatched.length };
}

async function main() {
  const t0 = Date.now();
  log(`=== ${TAG} start ===`);
  const shopify = await syncShopify();
  await recomputeDailyMetrics();
  const shipmentsImport = await importNewShipments();
  const shipmozoSync = await syncActiveShipments();
  const passbook = await syncPassbook();
  const pickupPendingReconcile = await syncPickupPendingReconcile();
  log(`=== ${TAG} done in ${((Date.now() - t0) / 1000).toFixed(1)}s ===`, JSON.stringify({ shopify, shipmentsImport, shipmozoSync, passbook, pickupPendingReconcile }));
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(async () => {
    await db.$disconnect();
    libsql.close();
  });
