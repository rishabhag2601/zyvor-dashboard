#!/usr/bin/env node
// Hourly Zyvor Inventory alert job: low-stock (<11) per opted-in variant +
// Meta Ads prepaid balance (<₹2,000). Crossing-based alerting only — fires
// once when a value crosses INTO the bad state, stays silent while it stays
// bad, and re-arms once it recovers. State lives in InventoryAlertVariant
// .alerted (per variant, zyvor.db) and Setting "zyvor:meta_balance_alerted"
// (mainDb, dev.db — Setting is never brand-routed, see lib/db.ts).
//
// Standalone script (not imported into the Next.js app), same pattern as
// scripts/meta-sync-zyvor.mjs / scripts/sync-zyvor.mjs: @libsql/client
// directly, .env.local read by hand, WAL + busy_timeout pragmas.
//
// Usage: node scripts/inventory-alert-zyvor.mjs

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, "..");

const env = {};
for (const line of readFileSync(join(ROOT, ".env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const BRAND = "zyvor";
const LOW_STOCK_THRESHOLD = 11; // alert when qty < 11 (i.e. 10 or lower)
const META_BALANCE_THRESHOLD = 2000; // rupees

const MAIN_DB_PATH = process.env.DATABASE_PATH ?? join(ROOT, "prisma", "dev.db");
const ZYVOR_DB_PATH = process.env.ZYVOR_DATABASE_PATH ?? join(ROOT, "prisma", "zyvor.db");
const mainDb = createClient({ url: `file:${MAIN_DB_PATH}` });
const db = createClient({ url: `file:${ZYVOR_DB_PATH}` });

const SQLITE_BUSY_TIMEOUT_MS = 5000;
async function applyPragmas() {
  try {
    await db.execute("PRAGMA journal_mode=WAL;");
    await db.execute(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
    await mainDb.execute("PRAGMA journal_mode=WAL;");
    await mainDb.execute(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (err) {
    console.error("[inventory-alert-zyvor] failed to apply PRAGMAs:", err instanceof Error ? err.message : err);
  }
}
await applyPragmas();

const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

async function getSetting(key) {
  const res = await mainDb.execute({ sql: "SELECT value FROM Setting WHERE key = ?", args: [key] });
  return res.rows[0]?.value ?? null;
}
async function setSetting(key, value) {
  await mainDb.execute({
    sql: `INSERT INTO Setting (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    args: [key, value],
  });
}

// ── Shopify auth (client_credentials — mirrors scripts/sync-zyvor.mjs) ─────
const SHOPIFY_DOMAIN = env.ZYVOR_SHOPIFY_STORE;
const SHOPIFY_TOKEN_STATIC = env.ZYVOR_SHOPIFY_ACCESS_TOKEN;
const SHOPIFY_CLIENT_ID = env.ZYVOR_SHOPIFY_CLIENT_ID;
const SHOPIFY_CLIENT_SECRET = env.ZYVOR_SHOPIFY_CLIENT_SECRET;

async function getShopifyToken() {
  if (SHOPIFY_CLIENT_ID && SHOPIFY_CLIENT_SECRET) {
    const res = await fetch(`https://${SHOPIFY_DOMAIN}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: "client_credentials", client_id: SHOPIFY_CLIENT_ID, client_secret: SHOPIFY_CLIENT_SECRET }),
    });
    const data = await res.json();
    if (res.ok && data.access_token) return data.access_token;
    log("shopify: client_credentials mint failed", JSON.stringify(data).slice(0, 300));
  }
  return SHOPIFY_TOKEN_STATIC || null;
}

// Batch-fetch current quantities for a set of variant ids — one GraphQL call
// per chunk of <=100 ids, not one call per variant, so this respects
// Shopify's throttle even if the alert-selected list grows large.
async function fetchVariantQuantities(token, variantIds) {
  const qtyById = {};
  const CHUNK = 100;
  for (let i = 0; i < variantIds.length; i += CHUNK) {
    const chunk = variantIds.slice(i, i + CHUNK);
    const gids = chunk.map((id) => `"gid://shopify/ProductVariant/${id}"`).join(",");
    const gql = `{ nodes(ids: [${gids}]) { ... on ProductVariant { id inventoryQuantity } } }`;
    const res = await fetch(`https://${SHOPIFY_DOMAIN}/admin/api/2024-01/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql }),
    });
    const data = await res.json();
    if (data?.errors) throw new Error(`Shopify GraphQL error: ${JSON.stringify(data.errors)}`);
    for (const node of data?.data?.nodes ?? []) {
      if (!node) continue;
      const id = String(node.id).split("/").pop();
      qtyById[id] = node.inventoryQuantity;
    }
  }
  return qtyById;
}

// ── WhatsApp send (mirrors lib/whatsapp/send.ts + sender.ts — this plain-mjs
// script can't import those TS modules) ────────────────────────────────────
const WA_GRAPH = "https://graph.facebook.com/v21.0";

async function getWaConfig() {
  const p = BRAND.toUpperCase();
  const phoneId = env[`${p}_WA_PHONE_ID`] || (await getSetting(`${BRAND}:wa_phone_id`)) || "";
  const token = env[`${p}_WA_TOKEN`] || (await getSetting(`${BRAND}:wa_token`)) || "";
  const wabaId = env[`${p}_WA_WABA_ID`] || (await getSetting(`${BRAND}:wa_waba_id`)) || "";
  return { phoneId, token, wabaId, configured: !!(phoneId && token) };
}

async function sendAlertTemplate(waCfg, templateKey, phone, bodyVars) {
  const tplRes = await db.execute({ sql: "SELECT * FROM WaTemplate WHERE brand = ? AND key = ?", args: [BRAND, templateKey] });
  const tpl = tplRes.rows[0];
  const metaName = tpl?.metaName || templateKey;
  const language = tpl?.language || "en";
  const body = (tpl?.bodyText || "").replace(/\{\{(\d+)\}\}/g, (_, n) => bodyVars[Number(n) - 1] ?? "");

  let result;
  if (!waCfg.configured) {
    result = { ok: false, error: "WhatsApp not configured (no phoneId/token)" };
  } else if (tpl && tpl.status !== "APPROVED") {
    result = { ok: false, error: `template not approved (${tpl.status})` };
  } else {
    try {
      const components = bodyVars.length ? [{ type: "body", parameters: bodyVars.map((text) => ({ type: "text", text })) }] : [];
      const res = await fetch(`${WA_GRAPH}/${waCfg.phoneId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bearer ${waCfg.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: phone,
          type: "template",
          template: { name: metaName, language: { code: language }, components },
        }),
      });
      const data = await res.json();
      result = res.ok ? { ok: true, waMessageId: data?.messages?.[0]?.id } : { ok: false, error: data?.error?.message || `HTTP ${res.status}` };
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : "network error" };
    }
  }

  await db.execute({
    sql: `INSERT INTO WaMessage (brand, contactPhone, direction, templateKey, trigger, waMessageId, status, error, body, createdAt, updatedAt)
          VALUES (?, ?, 'out', ?, 'inventory_alert_job', ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    args: [BRAND, phone, templateKey, result.waMessageId ?? "", result.ok ? "sent" : "failed", result.error ?? "", body],
  }).catch((err) => log(`WaMessage log write failed: ${err.message}`));

  return result;
}

// ── Meta balance (mirrors lib/metaBalance.ts) ───────────────────────────────
const DISPLAY_STRING_RE = /Available balance \(₹([\d,]+\.\d{2})/;

async function fetchMetaBalance() {
  // Env var wins over the Setting row — matches lib/meta.ts's resolveToken()
  // precedence (ZYVOR_ADS_TOKEN, not the never-set ZYVOR_META_ACCESS_TOKEN
  // name). This script can't import lib/meta.ts (standalone .mjs, no ts-node),
  // so the precedence is mirrored here by hand — keep both in sync.
  const p = BRAND.toUpperCase();
  const settingToken = await getSetting(`${BRAND}:meta_access_token`);
  const token = env[`${p}_ADS_TOKEN`] || settingToken;
  const account = env[`${p}_META_AD_ACCOUNT_ID`] || (await getSetting(`${BRAND}:meta_ad_account_id`));
  if (!token || !account) return { ok: false, error: "Meta not configured" };
  const params = new URLSearchParams({ fields: "balance,funding_source_details", access_token: token });
  const res = await fetch(`https://graph.facebook.com/v20.0/act_${account}?${params}`);
  const data = await res.json();
  if (data?.error) return { ok: false, error: data.error.message };
  const displayString = data?.funding_source_details?.display_string;
  const match = displayString ? DISPLAY_STRING_RE.exec(displayString) : null;
  if (match) return { ok: true, rupees: parseFloat(match[1].replace(/,/g, "")) };
  if (data?.balance != null) {
    log(`meta-balance: display_string missing/unparseable ("${displayString}") — falling back to balance/100`);
    return { ok: true, rupees: parseFloat(data.balance) / 100 };
  }
  return { ok: false, error: `no balance field in response: ${JSON.stringify(data).slice(0, 300)}` };
}

// ── Stage 1: low-stock crossing check ───────────────────────────────────────
async function checkInventoryAlerts(waCfg, recipients) {
  const selectedRes = await db.execute({ sql: "SELECT * FROM InventoryAlertVariant WHERE brand = ? AND selected = 1", args: [BRAND] });
  const selected = selectedRes.rows;
  if (selected.length === 0) {
    log("inventory: no variants opted in for alerts");
    return { checked: 0, alerted: 0, failed: 0 };
  }

  const token = await getShopifyToken();
  if (!token) {
    log("inventory: no Shopify token, skipping stock check");
    return { checked: 0, alerted: 0, failed: 0 };
  }

  let qtyById;
  try {
    qtyById = await fetchVariantQuantities(token, selected.map((r) => r.variantId));
  } catch (err) {
    log(`inventory: quantity fetch failed: ${err.message}`);
    return { checked: 0, alerted: 0, failed: selected.length };
  }

  let alerted = 0, failed = 0, checked = 0;
  for (const row of selected) {
    const qty = qtyById[row.variantId];
    if (qty === undefined) {
      log(`inventory: variant ${row.variantId} (${row.productTitle}) missing from Shopify response, skipping`);
      failed++;
      continue;
    }
    checked++;
    const wasAlerted = !!row.alerted;
    let nextAlerted = wasAlerted;

    if (qty < LOW_STOCK_THRESHOLD && !wasAlerted) {
      const label = `${row.productTitle}${row.variantTitle && row.variantTitle !== "Default Title" ? ` - ${row.variantTitle}` : ""}`;
      if (recipients.length === 0) {
        log(`inventory: ${label} crossed below ${LOW_STOCK_THRESHOLD} (qty=${qty}) but no WhatsApp recipients configured — not alerted, will retry once recipients exist`);
      } else {
        const results = await Promise.all(
          recipients.map((r) => sendAlertTemplate(waCfg, "inventory_low_stock", r.phone, [label, row.sku || "—", String(qty)]))
        );
        const allOk = results.every((r) => r.ok);
        if (allOk) {
          nextAlerted = true;
          alerted++;
          log(`inventory: ✓ alerted ${recipients.length} recipient(s) — ${label} qty=${qty}`);
        } else {
          failed++;
          log(`inventory: ✗ some/all sends failed for ${label} (qty=${qty}) — ${results.map((r) => r.error).filter(Boolean).join(" | ")} — will retry next hour`);
        }
      }
    } else if (qty >= LOW_STOCK_THRESHOLD && wasAlerted) {
      nextAlerted = false;
      log(`inventory: ${row.productTitle} recovered to qty=${qty} — re-armed`);
    }

    await db.execute({
      sql: "UPDATE InventoryAlertVariant SET lastQty = ?, alerted = ?, updatedAt = datetime('now') WHERE id = ?",
      args: [qty, nextAlerted ? 1 : 0, row.id],
    });
  }

  log(`inventory: checked=${checked} alerted=${alerted} failed=${failed}`);
  return { checked, alerted, failed };
}

// ── Stage 2: Meta balance crossing check ────────────────────────────────────
async function checkMetaBalance(waCfg, recipients) {
  const result = await fetchMetaBalance();
  if (!result.ok) {
    log(`meta-balance: fetch failed: ${result.error}`);
    return { alerted: false, failed: true };
  }

  const wasAlerted = (await getSetting(`${BRAND}:meta_balance_alerted`)) === "true";
  await setSetting(`${BRAND}:meta_balance_last_value`, String(result.rupees));

  if (result.rupees < META_BALANCE_THRESHOLD && !wasAlerted) {
    if (recipients.length === 0) {
      log(`meta-balance: crossed below ₹${META_BALANCE_THRESHOLD} (₹${result.rupees}) but no WhatsApp recipients configured — not alerted`);
      return { alerted: false, failed: false };
    }
    const results = await Promise.all(
      recipients.map((r) => sendAlertTemplate(waCfg, "meta_balance_low", r.phone, ["Zyvor", result.rupees.toFixed(2)]))
    );
    const allOk = results.every((r) => r.ok);
    if (allOk) {
      await setSetting(`${BRAND}:meta_balance_alerted`, "true");
      log(`meta-balance: ✓ alerted ${recipients.length} recipient(s) — balance=₹${result.rupees}`);
      return { alerted: true, failed: false };
    }
    log(`meta-balance: ✗ some/all sends failed (balance=₹${result.rupees}) — ${results.map((r) => r.error).filter(Boolean).join(" | ")} — will retry next hour`);
    return { alerted: false, failed: true };
  }

  if (result.rupees >= META_BALANCE_THRESHOLD && wasAlerted) {
    await setSetting(`${BRAND}:meta_balance_alerted`, "false");
    log(`meta-balance: recovered to ₹${result.rupees} — re-armed`);
  }
  return { alerted: false, failed: false };
}

// ── Stage 3: WhatsApp template status sync (piggybacked here per plan —
// mirrors lib/whatsapp/metaTemplates.ts:syncTemplateStatuses; this plain-mjs
// script can't import that TS module) ───────────────────────────────────────
async function syncWaTemplateStatuses(waCfg) {
  if (!waCfg.wabaId) {
    log("template-sync: no WABA ID configured, skipping");
    return { synced: 0, updated: 0 };
  }
  const localRes = await db.execute({ sql: "SELECT id, metaName FROM WaTemplate WHERE brand = ? AND metaName != ''", args: [BRAND] });
  if (localRes.rows.length === 0) {
    log("template-sync: no submitted templates to sync");
    return { synced: 0, updated: 0 };
  }
  const byName = new Map(localRes.rows.map((r) => [r.metaName, r]));

  const metaByName = new Map();
  let url = `${WA_GRAPH}/${waCfg.wabaId}/message_templates?${new URLSearchParams({
    fields: "name,status,category,language,rejected_reason,id",
    limit: "200",
    access_token: waCfg.token,
  })}`;
  let pages = 0;
  try {
    while (url && pages < 20) {
      const res = await fetch(url);
      const data = await res.json();
      if (data?.error) throw new Error(data.error.message);
      for (const t of data.data ?? []) metaByName.set(t.name, t);
      url = data.paging?.next ?? "";
      pages++;
    }
  } catch (err) {
    log(`template-sync: fetch failed: ${err.message}`);
    return { synced: 0, updated: 0, failed: true };
  }

  let updated = 0;
  for (const [name, local] of byName) {
    const remote = metaByName.get(name);
    if (!remote) continue;
    await db.execute({
      sql: "UPDATE WaTemplate SET status = ?, category = ?, language = ?, rejectedReason = ?, metaTemplateId = ?, updatedAt = datetime('now') WHERE id = ?",
      args: [remote.status, remote.category, remote.language, remote.rejected_reason ?? "", remote.id, local.id],
    });
    updated++;
  }
  log(`template-sync: synced=${metaByName.size} updated=${updated}`);
  return { synced: metaByName.size, updated };
}

async function main() {
  const t0 = Date.now();
  log("=== inventory-alert-zyvor start ===");
  const [waCfg, recipientsRes] = await Promise.all([
    getWaConfig(),
    db.execute({ sql: "SELECT * FROM WaAlertRecipient WHERE brand = ?", args: [BRAND] }),
  ]);
  const recipients = recipientsRes.rows;
  if (!waCfg.configured) log("warning: WhatsApp not configured (no phoneId/token) — sends will fail and log as such, no crash");

  const inventory = await checkInventoryAlerts(waCfg, recipients);
  const meta = await checkMetaBalance(waCfg, recipients);
  const templateSync = await syncWaTemplateStatuses(waCfg);
  log(`=== inventory-alert-zyvor done in ${((Date.now() - t0) / 1000).toFixed(1)}s ===`, JSON.stringify({ inventory, meta, templateSync }));
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => {
    mainDb.close();
    db.close();
  });
