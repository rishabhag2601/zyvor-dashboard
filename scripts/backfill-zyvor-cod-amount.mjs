#!/usr/bin/env node
// One-time backfill: Shipment.codAmount was never captured by the ordinary
// sync path for Zyvor — confirmed live 2026-09-15, ALL 1532 existing COD
// shipments in zyvor.db had codAmount NULL (100% gap, not a subset). Root
// cause was a pure mapping gap: scripts/sync-zyvor.mjs's importNewShipments()
// (Stage 3) and app/api/shipmozo/order-detail/[orderId]/route.ts's
// fetchAndPersist() both fetch the v1 /get-order-detail/{id} response, which
// DOES carry the amount (confirmed live — field `collectable_amount`, "0"
// for prepaid, order total for COD) — it was simply never read into the
// create/update payload. Both call sites are now fixed (see CLAUDE.md
// Changelog); this script is the one-time catch-up for rows that predate
// that fix.
//
// Uses the bulk webparex panel endpoint (/customer/orders, same one
// backfill-zyvor-shipmozo-status.mjs and app/api/shipmozo/ofd.ts /ndr.ts
// already use) rather than 1532 individual v1 get-order-detail calls — one
// paginated bulk fetch instead of per-order requests. That endpoint's field
// is named differently (`cod_amount` alongside `order_amount`, not
// `collectable_amount`) but is the same semantic value — same
// payment_type-gated pattern as ofd.ts's normalizeRow.
//
// Auth bootstrap (auto-mint + on-disk token cache) and fetchAllOrders() are
// copied verbatim from scripts/backfill-zyvor-shipmozo-status.mjs, which is
// itself a mirror of app/api/shipmozo/webparex-client.ts (TS, not importable
// from this plain-mjs script).
//
// Usage: node scripts/backfill-zyvor-cod-amount.mjs

import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const env = {};
for (const line of readFileSync(join(ROOT, ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const BRAND = "zyvor";
const WEBPAREX_USERNAME = env.WEBPAREX_USERNAME;
const WEBPAREX_PASSWORD = env.WEBPAREX_PASSWORD;
const WEBPAREX_BASE = "https://webparex.in/public/api";
const WEBPAREX_ORIGIN = "https://panel.shipmozo.com";
const WEBPAREX_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const WEBPAREX_LOGIN_ENDPOINT = "/customer/login";
const WEBPAREX_REFRESH_BUFFER_MS = 24 * 3600_000;
const WEBPAREX_MINT_FAILURE_COOLDOWN_MS = 5 * 60_000;
const WEBPAREX_TOKEN_CACHE_PATH = join(ROOT, "prisma", "webparex-token.json");

const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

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
async function getWebparexToken() {
  const candidate = webparexMemToken ?? readWebparexTokenCache() ?? env.WEBPAREX_TOKEN ?? null;
  if (candidate) {
    const exp = decodeWebparexJwtExp(candidate);
    const freshEnough = exp === null || exp * 1000 - Date.now() > WEBPAREX_REFRESH_BUFFER_MS;
    if (freshEnough) { webparexMemToken = candidate; return candidate; }
  }
  try {
    return await refreshWebparexViaLogin();
  } catch (mintErr) {
    const fallback = webparexMemToken ?? readWebparexTokenCache() ?? env.WEBPAREX_TOKEN ?? null;
    const exp = fallback ? decodeWebparexJwtExp(fallback) : null;
    const stillValid = !!fallback && (exp === null || exp * 1000 > Date.now());
    if (stillValid) {
      log(`webparex: auto-refresh failed (${mintErr.message}) — falling back to existing token`);
      webparexMemToken = fallback;
      return fallback;
    }
    throw new Error(`Webparex token expired and auto-refresh failed: ${mintErr.message}`);
  }
}
function webparexConfigured() {
  return !!(env.WEBPAREX_TOKEN || (WEBPAREX_USERNAME && WEBPAREX_PASSWORD));
}

async function webparexGet(path, attempt = 1) {
  const token = await getWebparexToken();
  const res = await fetch(`${WEBPAREX_BASE}${path}`, {
    headers: {
      accept: "application/json, text/plain, */*",
      authorization: `Bearer ${token}`,
      origin: WEBPAREX_ORIGIN,
      referer: `${WEBPAREX_ORIGIN}/`,
      "user-agent": WEBPAREX_USER_AGENT,
    },
  });
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 15;
    if (attempt > 5) throw new Error(`webparex: rate limited after ${attempt} attempts`);
    log(`webparex: rate limited, waiting ${retryAfter}s (attempt ${attempt})`);
    await new Promise((r) => setTimeout(r, retryAfter * 1000));
    return webparexGet(path, attempt + 1);
  }
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`webparex: non-JSON response (status ${res.status}) for ${path}`); }
  if (json.status === "INVALID_CREDENTIALS" || res.status === 401) {
    if (attempt > 2) throw new Error("webparex: token invalid after retry — re-check WEBPAREX_USERNAME/PASSWORD");
    webparexMemToken = null;
    log("webparex: token invalid, forcing refresh");
    await refreshWebparexViaLogin();
    return webparexGet(path, attempt + 1);
  }
  return json;
}

function toISTDateOnly(d) {
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

const db = new PrismaClient({ adapter: new PrismaLibSql({ url: `file:${join(ROOT, "prisma", "zyvor.db")}` }) });

async function fetchAllOrders(dateFrom, dateTo) {
  const rows = [];
  let page = 1, totalPages = 1;
  const MAX_PAGES = 60;
  do {
    const params = new URLSearchParams({ type: "DOM", date: `${dateFrom} to ${dateTo}`, page: String(page), order_by: "created_at", from: "WEB", no_warehouse: "false" });
    const resp = await webparexGet(`/customer/orders?${params.toString()}`);
    totalPages = resp.total_pages ?? 1;
    rows.push(...(resp.data ?? []));
    log(`  page ${page}/${totalPages}: ${resp.data?.length ?? 0} rows (total so far: ${rows.length})`);
    if (!resp.next_page_url || page >= totalPages) break;
    page++;
  } while (page <= MAX_PAGES);
  return rows;
}

async function main() {
  if (!webparexConfigured()) {
    console.error("Missing WEBPAREX_TOKEN / WEBPAREX_USERNAME+PASSWORD in .env.local");
    process.exit(1);
  }

  const target = await db.shipment.findMany({
    where: { brand: BRAND, provider: "shipmozo", paymentType: "COD", codAmount: null },
  });
  log(`${target.length} COD shipments with codAmount still NULL.`);
  if (target.length === 0) { await db.$disconnect(); return; }

  const earliest = await db.shipment.aggregate({ where: { brand: BRAND, provider: "shipmozo" }, _min: { orderDate: true } });
  const dateFrom = earliest._min.orderDate ? toISTDateOnly(new Date(earliest._min.orderDate.getTime() - 86400_000)) : "2025-01-01";
  const dateTo = toISTDateOnly(new Date());
  log(`=== Bulk webparex order fetch: ${dateFrom} to ${dateTo} ===`);

  const bulkRows = await fetchAllOrders(dateFrom, dateTo);
  log(`Fetched ${bulkRows.length} webparex order rows total.`);

  const byOrderId = new Map();
  const byRefOrderId = new Map();
  for (const row of bulkRows) {
    if (row.order_id) byOrderId.set(row.order_id, row);
    if (row.ref_order_id) {
      const existing = byRefOrderId.get(row.ref_order_id);
      if (!existing || (existing.order_status === "CANCELLED" && row.order_status !== "CANCELLED")) {
        byRefOrderId.set(row.ref_order_id, row);
      }
    }
  }

  let updated = 0, notFound = 0, noAmount = 0, failed = 0;
  for (const s of target) {
    const row = (s.orderId ? byOrderId.get(s.orderId) : undefined) ?? (s.shopifyOrderName ? byRefOrderId.get(s.shopifyOrderName) : undefined);
    if (!row) { notFound++; continue; }
    const raw = row.payment_type === "COD" ? row.cod_amount : row.order_amount;
    if (raw == null || raw === "") { noAmount++; continue; }
    try {
      await db.shipment.update({ where: { id: s.id }, data: { codAmount: Number(raw) } });
      updated++;
    } catch (e) {
      failed++;
      console.warn(`  failed to update shipment ${s.shopifyOrderName}: ${e.message}`);
    }
    if ((updated + notFound + noAmount + failed) % 200 === 0) log(`  progress: ${updated} updated, ${notFound} not found, ${noAmount} no amount, ${failed} failed`);
  }

  log(`=== Done: ${updated} updated, ${notFound} not found in webparex, ${noAmount} found but no amount field, ${failed} failed (of ${target.length} total) ===`);
  await db.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
