#!/usr/bin/env node
// One-off: add per-line-item `price` (discounted unit price, what the
// customer actually paid) to existing Order.lineItems JSON for every Zyvor
// order synced before sync-zyvor.mjs started capturing price.
//
// MERGE-ONLY, not a reseed: for each order this re-fetches lineItems from
// Shopify and only adds/updates the `price` key on each stored line item —
// title/quantity/productId/variantId/variantTitle/sku are left exactly as
// they are in the DB right now (untouched), so this can't repeat the
// 2026-09-07 clobber (see backfill-zyvor.mjs header) and doesn't race with
// any separate repair of that variant data.
//
// Matching: Shopify returns a line item in a stable order, so position i is
// tried first; if the count differs (item split/removed since original
// sync) it falls back to matching remaining fetched items by title. Any
// stored line item that still can't be matched is left with price: null
// (tooltip shows "price n/a", not a crash or ₹0).
//
// Usage: node scripts/backfill-zyvor-price.mjs

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";

const __dirname = dirname(fileURLToPath(import.meta.url));

const env = {};
for (const line of readFileSync(join(__dirname, "../.env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const DOMAIN = env.ZYVOR_SHOPIFY_STORE;
const CLIENT_ID = env.ZYVOR_SHOPIFY_CLIENT_ID;
const CLIENT_SECRET = env.ZYVOR_SHOPIFY_CLIENT_SECRET;
const STATIC_TOKEN = env.ZYVOR_SHOPIFY_ACCESS_TOKEN;

if (!DOMAIN || (!STATIC_TOKEN && !(CLIENT_ID && CLIENT_SECRET))) {
  console.error("Missing Zyvor Shopify credentials in .env.local");
  process.exit(1);
}

const zyvorDb = new PrismaClient({
  adapter: new PrismaLibSql({ url: `file:${join(__dirname, "../prisma/zyvor.db")}` }),
});

async function getShopifyToken() {
  if (CLIENT_ID && CLIENT_SECRET) {
    const res = await fetch(`https://${DOMAIN}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
    });
    const data = await res.json();
    if (data.access_token) return data.access_token;
    console.warn("client_credentials mint failed, falling back to static token:", data);
  }
  if (STATIC_TOKEN) return STATIC_TOKEN;
  throw new Error("No usable Shopify token");
}

// name -> fetched lineItems [{title, quantity, price}]
async function fetchAllPrices(token) {
  const byName = new Map();
  let cursor = null;
  let page = 1;

  do {
    const afterClause = cursor ? `, after: "${cursor}"` : "";
    const gql = `{
      orders(first: 250, query: "created_at:>1970-01-01T00:00:00Z"${afterClause}) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            name
            lineItems(first: 50) {
              edges { node { title quantity discountedUnitPriceSet { shopMoney { amount } } } }
            }
          }
        }
      }
    }`;

    const res = await fetch(`https://${DOMAIN}/admin/api/2024-01/graphql.json`, {
      method: "POST",
      headers: { "X-Shopify-Access-Token": token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: gql }),
    });
    const data = await res.json();
    if (data.errors) throw new Error("Shopify GraphQL error: " + JSON.stringify(data.errors));
    const ordersData = data?.data?.orders;
    const edges = ordersData?.edges ?? [];

    for (const e of edges) {
      const node = e.node;
      byName.set(
        node.name,
        node.lineItems.edges.map((li) => ({
          title: li.node.title,
          quantity: li.node.quantity,
          price: li.node.discountedUnitPriceSet?.shopMoney?.amount != null ? parseFloat(li.node.discountedUnitPriceSet.shopMoney.amount) : null,
        }))
      );
    }

    console.log(`  Page ${page}: ${edges.length} orders (total fetched so far: ${byName.size})`);
    cursor = ordersData?.pageInfo?.hasNextPage ? ordersData.pageInfo.endCursor : null;
    page++;
  } while (cursor);

  return byName;
}

function mergePrices(storedItems, fetchedItems) {
  const merged = storedItems.map((li) => ({ ...li }));
  let matchedCount = 0;

  if (fetchedItems && storedItems.length === fetchedItems.length) {
    // Fast path: positional match, validated by title so a reorder doesn't silently mismatch.
    let allTitlesMatch = true;
    for (let i = 0; i < storedItems.length; i++) {
      if (storedItems[i].title !== fetchedItems[i].title) { allTitlesMatch = false; break; }
    }
    if (allTitlesMatch) {
      for (let i = 0; i < merged.length; i++) {
        merged[i].price = fetchedItems[i].price;
        matchedCount++;
      }
      return { merged, matchedCount };
    }
  }

  // Fallback: match remaining fetched items to stored items by title (consumed once each).
  const pool = fetchedItems ? [...fetchedItems] : [];
  for (const item of merged) {
    const idx = pool.findIndex((f) => f.title === item.title);
    if (idx !== -1) {
      item.price = pool[idx].price;
      pool.splice(idx, 1);
      matchedCount++;
    } else {
      item.price = null;
    }
  }
  return { merged, matchedCount };
}

// Prod DB gets concurrent writes from the live app + 5-min cron — retry
// transient lock/timeout errors with backoff instead of aborting the run.
async function updateWithRetry(id, lineItems, tries = 5) {
  for (let i = 0; i < tries; i++) {
    try {
      await zyvorDb.order.update({ where: { id }, data: { lineItems } });
      return;
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
}

async function main() {
  console.log("=== Zyvor: backfilling per-line-item price ===");
  const token = await getShopifyToken();
  const pricesByName = await fetchAllPrices(token);
  console.log(`Fetched line-item prices for ${pricesByName.size} Shopify orders.\n`);

  const orders = await zyvorDb.order.findMany({
    where: { brand: "zyvor" },
    select: { id: true, name: true, lineItems: true },
  });
  console.log(`${orders.length} local Zyvor orders to update.\n`);

  let updated = 0;
  let orderNotFoundInShopify = 0;
  let totalLineItems = 0;
  let priceMissing = 0;

  for (const o of orders) {
    let stored;
    try {
      stored = JSON.parse(o.lineItems);
      if (!Array.isArray(stored)) continue;
    } catch {
      continue;
    }
    if (stored.length === 0) continue;

    const fetched = pricesByName.get(o.name);
    if (!fetched) orderNotFoundInShopify++;

    const { merged } = mergePrices(stored, fetched);
    totalLineItems += merged.length;
    priceMissing += merged.filter((li) => li.price == null).length;

    await updateWithRetry(o.id, JSON.stringify(merged));
    updated++;
    if (updated % 200 === 0) console.log(`  ${updated}/${orders.length}...`);
  }

  console.log(`\nDone. ${updated} orders updated.`);
  console.log(`Orders not found in current Shopify fetch (e.g. deleted): ${orderNotFoundInShopify}`);
  console.log(`Line items: ${totalLineItems} total, ${priceMissing} still missing price (${((priceMissing / totalLineItems) * 100).toFixed(1)}%).`);

  await zyvorDb.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
