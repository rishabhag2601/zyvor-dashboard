#!/usr/bin/env node
// Pull ALL Shopify orders from Jan 1 2026 → today, upsert to DB, recompute daily metrics.
// Preserves existing Meta spend data in DailyMetric.

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Load .env.local
const env = {};
for (const line of readFileSync(join(__dirname, "../.env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const DOMAIN = env.TOWISH_SHOPIFY_STORE || env.SHOPIFY_STORE_DOMAIN;
const CLIENT_ID = env.TOWISH_SHOPIFY_CLIENT_ID || env.SHOPIFY_CLIENT_ID;
const CLIENT_SECRET = env.TOWISH_SHOPIFY_CLIENT_SECRET || env.SHOPIFY_CLIENT_SECRET;

if (!DOMAIN || !CLIENT_ID || !CLIENT_SECRET) {
  console.error("Missing Shopify credentials in .env.local");
  process.exit(1);
}

// DB
const dbPath = join(__dirname, "../prisma/dev.db");
const adapter = new PrismaLibSql({ url: `file:${dbPath}` });
const db = new PrismaClient({ adapter });

// IST date from ISO string
function toISTDate(iso) {
  const d = new Date(new Date(iso).getTime() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

// Get Shopify OAuth token
async function getToken() {
  const res = await fetch(`https://${DOMAIN}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
  });
  const data = await res.json();
  if (!data.access_token) throw new Error("Token mint failed: " + JSON.stringify(data));
  return data.access_token;
}

// Fetch all orders since a date with cursor pagination
async function fetchAllOrders(token, since) {
  const all = [];
  let cursor = null;
  let page = 1;

  do {
    const afterClause = cursor ? `, after: "${cursor}"` : "";
    const gql = `{
      orders(first: 250, query: "created_at:>${since}"${afterClause}) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id name createdAt
            totalPriceSet { shopMoney { amount } }
            displayFinancialStatus
            displayFulfillmentStatus
            customer { firstName lastName }
            lineItems(first: 20) {
              edges { node { title quantity } }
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
    const ordersData = data?.data?.orders;
    const edges = ordersData?.edges ?? [];

    for (const e of edges) {
      const node = e.node;
      const customer = node.customer;
      const lineItems = node.lineItems.edges;
      all.push({
        id: node.id,
        name: node.name,
        createdAt: node.createdAt,
        customerName: customer ? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() : "Guest",
        totalPrice: parseFloat(node.totalPriceSet.shopMoney.amount),
        financialStatus: node.displayFinancialStatus,
        fulfillmentStatus: node.displayFulfillmentStatus,
        lineItemCount: lineItems.reduce((s, li) => s + li.node.quantity, 0),
        lineItems: lineItems.map((li) => ({ title: li.node.title, quantity: li.node.quantity })),
      });
    }

    console.log(`  Page ${page}: ${edges.length} orders (total so far: ${all.length})`);
    cursor = ordersData?.pageInfo?.hasNextPage ? ordersData.pageInfo.endCursor : null;
    page++;
  } while (cursor);

  return all;
}

async function main() {
  console.log("Minting Shopify token...");
  const token = await getToken();
  console.log("Token minted. Fetching all orders from 2026-01-01...");

  const orders = await fetchAllOrders(token, "2026-01-01T00:00:00Z");
  console.log(`\nFetched ${orders.length} orders total.`);

  // Upsert all orders
  console.log("Upserting to DB...");
  let upserted = 0;
  for (const o of orders) {
    await db.order.upsert({
      where: { id: o.id },
      create: {
        id: o.id, name: o.name,
        createdAt: new Date(o.createdAt),
        customerName: o.customerName,
        totalPrice: o.totalPrice,
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        lineItemCount: o.lineItemCount,
        lineItems: JSON.stringify(o.lineItems),
      },
      update: {
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        lineItemCount: o.lineItemCount,
        lineItems: JSON.stringify(o.lineItems),
        totalPrice: o.totalPrice,
        customerName: o.customerName,
      },
    });
    upserted++;
    if (upserted % 50 === 0) console.log(`  ${upserted}/${orders.length} upserted...`);
  }
  console.log(`All ${upserted} orders upserted.`);

  // Recompute daily shopify metrics from ALL gid:// orders
  console.log("\nRecomputing daily metrics from all real orders...");
  const allRealOrders = await db.order.findMany({ where: { id: { startsWith: "gid://" } } });

  const byDate = {};
  for (const o of allRealOrders) {
    const d = toISTDate(o.createdAt.toISOString());
    if (!byDate[d]) byDate[d] = { orders: 0, revenue: 0, quantity: 0 };
    byDate[d].orders++;
    byDate[d].revenue += o.totalPrice;
    byDate[d].quantity += o.lineItemCount;
  }

  let daysUpdated = 0;
  for (const [date, { orders: cnt, revenue, quantity }] of Object.entries(byDate)) {
    await db.dailyMetric.upsert({
      where: { date_brand: { date, brand: "towish" } },
      create: { date, brand: "towish", shopifyOrders: cnt, shopifyRevenue: revenue, shopifyQuantity: quantity },
      update: { shopifyOrders: cnt, shopifyRevenue: revenue, shopifyQuantity: quantity },
      // Meta fields (metaSpend, impressions, etc.) are NOT touched — preserved
    });
    daysUpdated++;
  }

  console.log(`Updated ${daysUpdated} days in DailyMetric.`);

  // Summary
  const totalRevenue = allRealOrders.reduce((s, o) => s + o.totalPrice, 0);
  const totalUnits = allRealOrders.reduce((s, o) => s + o.lineItemCount, 0);
  console.log(`\n✓ Done!`);
  console.log(`  Total orders in DB: ${allRealOrders.length}`);
  console.log(`  Total revenue: ₹${Math.round(totalRevenue).toLocaleString("en-IN")}`);
  console.log(`  Total units: ${totalUnits}`);

  await db.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
