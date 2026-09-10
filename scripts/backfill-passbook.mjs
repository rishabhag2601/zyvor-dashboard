#!/usr/bin/env node
// Manual full-window webparex passbook backfill/re-verify for Zyvor. The
// regular cron (scripts/sync-zyvor.mjs Stage 5) already backfills everything
// on its first-ever run (no cursor => from 2026-01-01) and stays incremental
// after that — this script exists for re-running an arbitrary explicit
// window on demand (e.g. re-verify integrity, or pull further back if
// webparex ever exposes older data). Unlike the cron stage, this always
// walks every page (no early-stop, no cadence gate) — upsert makes re-runs
// safe.
// Usage: node scripts/backfill-passbook.mjs [--from=YYYY-MM-DD] [--to=YYYY-MM-DD]
// Defaults: from=2026-01-01, to=today (IST).

import { readFileSync } from "node:fs";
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
const WEBPAREX_TOKEN = env.WEBPAREX_TOKEN;
const WEBPAREX_BASE = "https://webparex.in/public/api";
const WEBPAREX_ORIGIN = "https://panel.shipmozo.com";
const WEBPAREX_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const db = new PrismaClient({ adapter: new PrismaLibSql({ url: `file:${join(ROOT, "prisma", "zyvor.db")}` }) });
const log = (...args) => console.log(`[${new Date().toISOString()}]`, ...args);

function argValue(name, fallback) {
  const arg = process.argv.find((a) => a.startsWith(`--${name}=`));
  return arg ? arg.split("=")[1] : fallback;
}

function toISTDate(d) {
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

function categorizeNarration(narration) {
  if (narration === "Order Shipping amount Deducted") return "FORWARD_SHIPPING";
  if (narration === "Order RTO amount Deducted") return "RTO_SHIPPING";
  if (narration === "Order Cancel amount Received") return "CANCEL_REFUND";
  return "OTHER";
}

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

async function webparexGet(path) {
  const res = await fetch(`${WEBPAREX_BASE}${path}`, {
    headers: {
      accept: "application/json, text/plain, */*",
      authorization: `Bearer ${WEBPAREX_TOKEN}`,
      origin: WEBPAREX_ORIGIN,
      referer: `${WEBPAREX_ORIGIN}/`,
      "user-agent": WEBPAREX_USER_AGENT,
    },
  });
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 30;
    const err = new Error(`rate limited (retry-after ${retryAfter}s)`);
    err.rateLimited = true;
    err.retryAfter = retryAfter;
    throw err;
  }
  if (res.status === 401) throw new Error("webparex: token expired — re-capture WEBPAREX_TOKEN");
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`webparex: non-JSON response (status ${res.status})`); }
  if (json.status === "INVALID_CREDENTIALS") throw new Error("webparex: token expired — re-capture WEBPAREX_TOKEN");
  return json;
}

async function webparexGetThrottled(path) {
  try {
    return await webparexGet(path);
  } catch (err) {
    if (err.rateLimited) {
      log(`rate limited — waiting ${err.retryAfter}s`);
      await new Promise((r) => setTimeout(r, err.retryAfter * 1000));
      return webparexGet(path);
    }
    throw err;
  }
}

async function main() {
  if (!WEBPAREX_TOKEN) { console.error("WEBPAREX_TOKEN not configured in .env.local"); process.exit(1); }
  const fromDate = argValue("from", "2026-01-01");
  const toDateStr = argValue("to", toISTDate(new Date()));
  log(`backfilling passbook ${fromDate} to ${toDateStr}`);

  let page = 1, totalPages = 1, synced = 0, updated = 0, created = 0;
  const distinctNarrations = new Set();
  const byCategory = {};

  do {
    const resp = await webparexGetThrottled(`/customer/passbook?page=${page}&date=${fromDate}+to+${toDateStr}&from=WEB`);
    if (resp.result !== "1" || !Array.isArray(resp.data)) {
      log(`bad response on page ${page}, stopping`, JSON.stringify(resp).slice(0, 300));
      break;
    }
    totalPages = resp.total_pages ?? 1;

    for (const row of resp.data) {
      distinctNarrations.add(row.narration);
      const txnDate = parsePassbookDate(row.created_at);
      if (!txnDate) { log(`unparseable created_at "${row.created_at}" on id ${row.id}, skipping`); continue; }
      const category = categorizeNarration(row.narration);
      const amount = Math.abs(Number(row.amount)) * (row.type === "DEBIT" ? -1 : 1);
      const existing = await db.walletTransaction.findUnique({ where: { brand_passbookId: { brand: BRAND, passbookId: row.id } } });
      await db.walletTransaction.upsert({
        where: { brand_passbookId: { brand: BRAND, passbookId: row.id } },
        create: {
          brand: BRAND, passbookId: row.id, txnDate,
          orderId: row.order_id || null, awb: row.awb_number || null,
          narration: row.narration, category, type: row.type, amount,
          balance: row.balance != null ? Number(row.balance) : null, raw: JSON.stringify(row),
        },
        update: {
          txnDate, orderId: row.order_id || null, awb: row.awb_number || null,
          narration: row.narration, category, type: row.type, amount,
          balance: row.balance != null ? Number(row.balance) : null, raw: JSON.stringify(row),
        },
      });
      existing ? updated++ : created++;
      synced++;
      byCategory[category] = (byCategory[category] ?? 0) + 1;
    }
    log(`page ${page}/${totalPages} done (${resp.data.length} rows)`);
    page++;
  } while (page <= totalPages);

  log(`done: ${synced} rows (${created} new, ${updated} updated)`);
  log(`by category: ${JSON.stringify(byCategory)}`);
  log(`distinct narrations: ${[...distinctNarrations].join(" | ")}`);
}

main()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => db.$disconnect());
