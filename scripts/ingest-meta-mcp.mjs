#!/usr/bin/env node
// Transform Meta MCP result file → ingest API call
// Also pulls Shopify orders for full historical backfill.
// Run: node scripts/ingest-meta-mcp.mjs <path-to-mcp-result-file>
//
// Usage after fetching via Claude MCP tool:
//   node scripts/ingest-meta-mcp.mjs <path>

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const MCP_FILE = process.argv[2];
if (!MCP_FILE) {
  console.error("Usage: node scripts/ingest-meta-mcp.mjs <mcp-result-file>");
  process.exit(1);
}

const envPath = join(dirname(fileURLToPath(import.meta.url)), "../.env.local");
const env = {};
for (const line of readFileSync(envPath, "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const SHOPIFY_STORE    = env.TOWISH_SHOPIFY_STORE || env.SHOPIFY_STORE_DOMAIN;
const SHOPIFY_CLIENT_ID     = env.TOWISH_SHOPIFY_CLIENT_ID || env.SHOPIFY_CLIENT_ID;
const SHOPIFY_CLIENT_SECRET = env.TOWISH_SHOPIFY_CLIENT_SECRET || env.SHOPIFY_CLIENT_SECRET;
const AUTH_SECRET      = env.AUTH_SECRET;
const BASE_URL         = "http://localhost:3000";
const SINCE            = "2026-01-01";

const MONTH_MAP = {
  january:"01", february:"02", march:"03", april:"04", may:"05", june:"06",
  july:"07", august:"08", september:"09", october:"10", november:"11", december:"12",
};

function parseMetaDate(str) {
  // "1 January 2026" → "2026-01-01"
  const parts = str.trim().split(/\s+/);
  const day = String(parseInt(parts[0], 10)).padStart(2, "0");
  const mon = MONTH_MAP[parts[1].toLowerCase()] || "01";
  return `${parts[2]}-${mon}-${day}`;
}

function parseNum(str) {
  if (!str) return 0;
  return parseFloat(String(str).replace(/[^0-9.]/g, "")) || 0;
}

function parseInt2(str) {
  if (!str) return 0;
  return parseInt(String(str).replace(/[^0-9]/g, ""), 10) || 0;
}

// ── Parse Meta MCP file ───────────────────────────────────────────────────────
function parseMetaFile(filePath) {
  const raw = readFileSync(filePath, "utf8");
  let entities;
  try {
    const outer = JSON.parse(raw);
    entities = JSON.parse(outer.ad_entities);
  } catch {
    entities = JSON.parse(raw);
  }

  const arr = Array.isArray(entities) ? entities : Object.values(entities);
  const rows = [];

  for (const e of arr) {
    const date = parseMetaDate(e.date_start);
    const spend = parseNum(e.amount_spent);
    const purchases = parseInt2(e["actions:omni_purchase"] ?? "0");
    const roas = parseNum(e.purchase_roas);
    rows.push({
      date,
      spend,
      impressions: parseInt2(e.impressions),
      clicks: parseInt2(e.clicks),
      ctr: parseNum(e.ctr),
      purchases,
      roas,
    });
  }

  rows.sort((a, b) => a.date.localeCompare(b.date));
  return rows;
}

// ── Shopify ───────────────────────────────────────────────────────────────────
async function getShopifyToken() {
  const res = await fetch(`https://${SHOPIFY_STORE}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: SHOPIFY_CLIENT_ID, client_secret: SHOPIFY_CLIENT_SECRET }),
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) throw new Error(`Shopify token: ${JSON.stringify(data)}`);
  return data.access_token;
}

async function fetchAllShopifyOrders(token) {
  const sinceISO = new Date(SINCE + "T00:00:00Z").toISOString();
  const all = [];
  let cursor = null;

  do {
    const afterClause = cursor ? `, after: "${cursor}"` : "";
    const gql = `{
      orders(first: 250, query: "created_at:>${sinceISO}"${afterClause}) {
        pageInfo { hasNextPage endCursor }
        edges { node {
          id name createdAt
          totalPriceSet { shopMoney { amount } }
          displayFinancialStatus displayFulfillmentStatus
          customer { firstName lastName }
          lineItems(first: 10) { edges { node { title quantity } } }
        } }
      }
    }`;

    const res = await fetch(`https://${SHOPIFY_STORE}/admin/api/2024-01/graphql.json`, {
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

    cursor = ordersData?.pageInfo?.hasNextPage ? ordersData.pageInfo.endCursor : null;
    if (cursor) await new Promise((r) => setTimeout(r, 200));
  } while (cursor);

  return all;
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log("Parsing Meta MCP file:", MCP_FILE);
  const metaInsights = parseMetaFile(MCP_FILE);
  console.log(`  → ${metaInsights.length} days (${metaInsights[0]?.date} → ${metaInsights.at(-1)?.date})`);

  const totalSpend = metaInsights.reduce((s, r) => s + r.spend, 0).toFixed(2);
  const totalClicks = metaInsights.reduce((s, r) => s + r.clicks, 0);
  const totalPurchases = metaInsights.reduce((s, r) => s + r.purchases, 0);
  console.log(`  → Total spend: ₹${totalSpend} | clicks: ${totalClicks} | purchases: ${totalPurchases}`);

  console.log("\nFetching Shopify orders since", SINCE, "...");
  const token = await getShopifyToken();
  const orders = await fetchAllShopifyOrders(token);
  console.log(`  → ${orders.length} orders fetched`);

  console.log("\nSending to ingest API...");
  const res = await fetch(`${BASE_URL}/api/ingest`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${AUTH_SECRET}` },
    body: JSON.stringify({ orders, metaInsights }),
  });
  const result = await res.json();
  if (!res.ok) throw new Error(`Ingest failed: ${JSON.stringify(result)}`);
  console.log(`  ✓ Ingested: ${result.ingested.orders} orders, ${result.ingested.metaInsights} Meta days`);
  console.log("\nDone. Reload the dashboard.");
}

main().catch((e) => { console.error("\n✗", e.message); process.exit(1); });
