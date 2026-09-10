#!/usr/bin/env node
// One-time backfill: phone + tags for every existing Zyvor order. The ongoing
// cron (sync-zyvor.mjs) only touches orders with updated_at > cursor, so the
// ~1087 orders synced before that script learned phone/tags need a one-time
// full pull. Idempotent — safe to re-run.
//   node scripts/backfill-cod-fields.mjs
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
const SHOPIFY_DOMAIN = env.ZYVOR_SHOPIFY_STORE;
const SHOPIFY_TOKEN_STATIC = env.ZYVOR_SHOPIFY_ACCESS_TOKEN;
const SHOPIFY_CLIENT_ID = env.ZYVOR_SHOPIFY_CLIENT_ID;
const SHOPIFY_CLIENT_SECRET = env.ZYVOR_SHOPIFY_CLIENT_SECRET;

const db = new PrismaClient({ adapter: new PrismaLibSql({ url: `file:${join(ROOT, "prisma", "zyvor.db")}` }) });

// Mirrors sync-zyvor.mjs getShopifyToken() — custom-app client_credentials auth.
async function getShopifyToken() {
  if (SHOPIFY_TOKEN_STATIC) return SHOPIFY_TOKEN_STATIC;
  if (!SHOPIFY_CLIENT_ID || !SHOPIFY_CLIENT_SECRET) return null;
  const res = await fetch(`https://${SHOPIFY_DOMAIN}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: SHOPIFY_CLIENT_ID, client_secret: SHOPIFY_CLIENT_SECRET }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) { console.error("shopify: token mint failed", JSON.stringify(data).slice(0, 300)); return null; }
  return data.access_token;
}

async function main() {
  if (!SHOPIFY_DOMAIN) throw new Error("missing ZYVOR_SHOPIFY_STORE");
  const SHOPIFY_TOKEN = await getShopifyToken();
  if (!SHOPIFY_TOKEN) throw new Error("could not obtain Shopify token");

  let cursor = null, page = 0, updated = 0, scanned = 0;
  do {
    const afterClause = cursor ? `, after: "${cursor}"` : "";
    const gql = `{
      orders(first: 250${afterClause}, query: "created_at:>2020-01-01") {
        pageInfo { hasNextPage endCursor }
        edges { node { id phone tags customer { phone } } }
      }
    }`;
    const res = await fetch(`https://${SHOPIFY_DOMAIN}/admin/api/2024-01/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": SHOPIFY_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql }),
    });
    const data = await res.json();
    const ordersData = data?.data?.orders;
    if (!ordersData) { console.error("bad response", JSON.stringify(data).slice(0, 300)); break; }
    page++;

    for (const { node } of ordersData.edges) {
      scanned++;
      const phone = node.phone || node.customer?.phone || null;
      const tags = JSON.stringify(node.tags ?? []);
      const existing = await db.order.findUnique({ where: { id: node.id }, select: { phone: true, tags: true } });
      if (!existing) continue; // order not in our DB (e.g. filtered out elsewhere)
      if (existing.phone === phone && existing.tags === tags) continue;
      await db.order.update({ where: { id: node.id }, data: { phone: phone ?? existing.phone, tags } });
      updated++;
    }
    console.log(`page ${page}: scanned ${scanned}, updated ${updated} so far`);
    cursor = ordersData.pageInfo?.hasNextPage ? ordersData.pageInfo.endCursor : null;
  } while (cursor);

  console.log(`done — scanned ${scanned} Shopify orders, updated ${updated} rows`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => db.$disconnect());
