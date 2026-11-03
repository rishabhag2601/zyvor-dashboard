#!/usr/bin/env node
// One-time full historical backfill for Zyvor:
//   1. Pull every Shopify order ever placed (no date cap) — including phone/email,
//      which the regular sync never fetched — upsert into prisma/zyvor.db.
//   2. Recompute DailyMetric from the full order set (Meta fields untouched — zyvor has none).
//   3. For every order with no Shipment row yet (any fulfillment status), look it
//      up in Shipmozo and create one.
//
// DESTRUCTIVE-REWRITE WARNING (2026-09-08 postmortem): a manual rerun of this
// script on 2026-09-07 clobbered Order.lineItems on ~1500 orders because its
// GraphQL query omitted `variant { id title }` — its upsert unconditionally
// overwrites lineItems, so it silently stripped the variantId/variantTitle
// that scripts/sync-zyvor.mjs's regular 5-min cron had correctly written.
// That broke Product_Quantity's variant-keyed stock matching (duplicate
// number+dash rows). The query below now mirrors sync-zyvor.mjs's line-item
// shape exactly (see its ~line 430/476) specifically to prevent a repeat.
// Still: do NOT run this casually. Requires --confirm-reseed. If you only
// need to refresh recent orders, use sync-zyvor.mjs instead — it runs on
// cron and is safe to invoke ad hoc.
// Usage: node scripts/backfill-zyvor.mjs --confirm-reseed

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
const SM_PUBLIC = env.ZYVOR_SHIPMOZO_PUBLIC_KEY;
const SM_PRIVATE = env.ZYVOR_SHIPMOZO_PRIVATE_KEY;
const SM_BASE = "https://shipping-api.com/app/api/v1";

if (!DOMAIN || (!STATIC_TOKEN && !(CLIENT_ID && CLIENT_SECRET))) {
  console.error("Missing Zyvor Shopify credentials in .env.local");
  process.exit(1);
}

if (!process.argv.includes("--confirm-reseed")) {
  console.error(
    "\n*** REFUSING TO RUN ***\n" +
    "This is a full-history reseed that overwrites Order.lineItems for every\n" +
    "Zyvor order. A casual rerun of this exact script on 2026-09-07 already\n" +
    "corrupted variant data on ~1500 orders (see header comment). If you\n" +
    "really mean to do a full reseed, rerun with --confirm-reseed. For\n" +
    "routine syncing, use scripts/sync-zyvor.mjs instead.\n"
  );
  process.exit(1);
}

const zyvorDb = new PrismaClient({
  adapter: new PrismaLibSql({ url: `file:${join(__dirname, "../prisma/zyvor.db")}` }),
});
const mainDb = new PrismaClient({
  adapter: new PrismaLibSql({ url: `file:${join(__dirname, "../prisma/dev.db")}` }),
});

function toISTDate(iso) {
  return new Date(new Date(iso).getTime() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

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

// No lower bound — "created_at:>1970-01-01" pulls every order the store has ever had.
async function fetchAllOrders(token) {
  const all = [];
  let cursor = null;
  let page = 1;

  do {
    const afterClause = cursor ? `, after: "${cursor}"` : "";
    const gql = `{
      orders(first: 250, query: "created_at:>1970-01-01T00:00:00Z"${afterClause}) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id name createdAt email phone
            totalPriceSet { shopMoney { amount } }
            displayFinancialStatus
            displayFulfillmentStatus
            customer { firstName lastName }
            lineItems(first: 50) {
              edges { node { title quantity sku product { id } variant { id title } discountedUnitPriceSet { shopMoney { amount } } } }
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
      const customer = node.customer;
      const lineItems = node.lineItems.edges;
      all.push({
        id: node.id,
        name: node.name,
        createdAt: node.createdAt,
        email: node.email ?? null,
        phone: node.phone ?? null,
        customerName: customer ? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() : "Guest",
        totalPrice: parseFloat(node.totalPriceSet.shopMoney.amount),
        financialStatus: node.displayFinancialStatus,
        fulfillmentStatus: node.displayFulfillmentStatus,
        lineItemCount: lineItems.reduce((s, li) => s + li.node.quantity, 0),
        // Shape mirrors sync-zyvor.mjs's order line-item mapping exactly
        // (~line 472-481) — that's the reference this must match.
        lineItems: lineItems.map((li) => ({
          title: li.node.title,
          quantity: li.node.quantity,
          productId: li.node.product?.id ? li.node.product.id.split("/").pop() : undefined,
          variantId: li.node.variant?.id ? li.node.variant.id.split("/").pop() : undefined,
          variantTitle: li.node.variant?.title && li.node.variant.title !== "Default Title" ? li.node.variant.title : undefined,
          sku: li.node.sku || undefined,
          price: li.node.discountedUnitPriceSet?.shopMoney?.amount != null ? parseFloat(li.node.discountedUnitPriceSet.shopMoney.amount) : null,
        })),
      });
    }

    console.log(`  Page ${page}: ${edges.length} orders (total so far: ${all.length})`);
    cursor = ordersData?.pageInfo?.hasNextPage ? ordersData.pageInfo.endCursor : null;
    page++;
  } while (cursor);

  return all;
}

async function smGet(path, attempt = 1) {
  const res = await fetch(`${SM_BASE}${path}`, {
    method: "GET",
    headers: { "Content-Type": "application/json", "public-key": SM_PUBLIC, "private-key": SM_PRIVATE },
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    if (attempt < 4) {
      const wait = 1500 * attempt;
      console.warn(`  smGet ${path}: non-JSON response (status ${res.status}), retrying in ${wait}ms (attempt ${attempt})`);
      await new Promise((r) => setTimeout(r, wait));
      return smGet(path, attempt + 1);
    }
    console.warn(`  smGet ${path}: non-JSON response after ${attempt} attempts, treating as no-match`);
    return { result: "0", data: [] };
  }
}

// Mirrors app/api/shipmozo/status.ts normalizeStatus (RTO check before delivered
// exact-match, to not misclassify "RTO Delivered" as a successful delivery).
const RTO = ["rto"];
const DELIVERED = ["delivered"];
function normalizeStatus(raw) {
  if (!raw) return "pending";
  const lower = raw.toLowerCase();
  if (RTO.some((s) => lower.includes(s))) return "rto";
  if (DELIVERED.some((s) => lower === s)) return "delivered";
  if (lower.includes("out for delivery") || lower.includes("out_for_delivery")) return "out_for_delivery";
  if (lower.includes("transit")) return "in_transit";
  if (lower.includes("pickup pending") || lower === "scheduled") return "pickup_scheduled";
  if (lower.includes("pickup scheduled") || lower.includes("pickup_scheduled")) return "pickup_scheduled";
  if (lower.includes("picked") || lower.includes("rider assigned")) return "picked_up";
  if (lower.includes("cancel")) return "cancelled";
  return lower.replace(/\s+/g, "_");
}

async function main() {
  console.log("=== Shopify: fetching full order history for Zyvor ===");
  const token = await getShopifyToken();
  const orders = await fetchAllOrders(token);
  console.log(`Fetched ${orders.length} orders total.\n`);

  console.log("Upserting orders into zyvor.db...");
  let upserted = 0;
  for (const o of orders) {
    await zyvorDb.order.upsert({
      where: { id: o.id },
      create: {
        id: o.id, brand: "zyvor", name: o.name,
        createdAt: new Date(o.createdAt),
        customerName: o.customerName,
        totalPrice: o.totalPrice,
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        lineItemCount: o.lineItemCount,
        lineItems: JSON.stringify(o.lineItems),
        phone: o.phone,
        email: o.email,
      },
      update: {
        financialStatus: o.financialStatus,
        fulfillmentStatus: o.fulfillmentStatus,
        lineItemCount: o.lineItemCount,
        lineItems: JSON.stringify(o.lineItems),
        totalPrice: o.totalPrice,
        customerName: o.customerName,
        phone: o.phone,
        email: o.email,
      },
    });
    upserted++;
    if (upserted % 50 === 0) console.log(`  ${upserted}/${orders.length}...`);
  }
  console.log(`All ${upserted} orders upserted.\n`);

  console.log("Recomputing DailyMetric from full order set...");
  const allOrders = await zyvorDb.order.findMany({ where: { brand: "zyvor" } });
  const byDate = {};
  for (const o of allOrders) {
    const d = toISTDate(o.createdAt.toISOString());
    if (!byDate[d]) byDate[d] = { orders: 0, revenue: 0, quantity: 0 };
    byDate[d].orders++;
    byDate[d].revenue += o.totalPrice;
    byDate[d].quantity += o.lineItemCount;
  }
  let daysUpdated = 0;
  for (const [date, { orders: cnt, revenue, quantity }] of Object.entries(byDate)) {
    await zyvorDb.dailyMetric.upsert({
      where: { date_brand: { date, brand: "zyvor" } },
      create: { date, brand: "zyvor", shopifyOrders: cnt, shopifyRevenue: revenue, shopifyQuantity: quantity },
      update: { shopifyOrders: cnt, shopifyRevenue: revenue, shopifyQuantity: quantity },
    });
    daysUpdated++;
  }
  console.log(`Updated ${daysUpdated} days in DailyMetric.\n`);

  console.log("=== Shipmozo: filling shipment gaps (every order, any fulfillment status) ===");
  const existing = await zyvorDb.shipment.findMany({
    where: { brand: "zyvor", provider: "shipmozo" },
    select: { shopifyOrderName: true },
  });
  const existingNames = new Set(existing.map((s) => s.shopifyOrderName).filter(Boolean));
  const toImport = allOrders.filter((o) => !existingNames.has(o.name));
  console.log(`${toImport.length} orders have no shipment row yet.`);

  let orderPrefix = (await mainDb.setting.findUnique({ where: { key: "zyvor:shipmozo_order_prefix" } }))?.value?.trim() ?? "";
  let imported = 0;
  let enriched = 0;
  for (const order of toImport) {
    const num = order.name.replace(/^(?:#|ZYV-)/, "");
    const candidates = [...(orderPrefix ? [`${orderPrefix}${num}`] : []), order.name, num];

    let detail = null;
    let resolvedOrderId = null;
    for (const candidate of candidates) {
      const resp = await smGet(`/get-order-detail/${encodeURIComponent(candidate)}`);
      if (resp.result === "1" && Array.isArray(resp.data) && resp.data.length > 0) {
        detail = resp.data[0];
        resolvedOrderId = detail.order_id ?? candidate;
        if (!orderPrefix && resolvedOrderId.endsWith(num) && resolvedOrderId.length > num.length) {
          orderPrefix = resolvedOrderId.slice(0, resolvedOrderId.length - num.length);
          await mainDb.setting.upsert({
            where: { key: "zyvor:shipmozo_order_prefix" },
            update: { value: orderPrefix },
            create: { key: "zyvor:shipmozo_order_prefix", value: orderPrefix },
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

    await zyvorDb.shipment.create({
      data: {
        brand: "zyvor",
        provider: "shipmozo",
        shopifyOrderName: order.name,
        orderDate: order.createdAt,
        orderId: resolvedOrderId,
        referenceId: resolvedOrderId,
        awbNumber, courier, lrNumber, status, paymentType, shippingCost,
        pickupScheduled: ["pickup_scheduled", "picked_up"].includes(status),
        lastSynced: detail ? new Date() : null,
      },
    });
    imported++;
    if (detail) enriched++;
    if (imported % 25 === 0) console.log(`  ${imported}/${toImport.length}...`);
  }
  console.log(`Imported ${imported} shipment rows (${enriched} enriched from Shipmozo, ${imported - enriched} left pending — no match found).\n`);

  const totalRevenue = allOrders.reduce((s, o) => s + o.totalPrice, 0);
  console.log("=== Done ===");
  console.log(`  Orders in zyvor.db: ${allOrders.length}`);
  console.log(`  Total revenue: ₹${Math.round(totalRevenue).toLocaleString("en-IN")}`);
  console.log(`  Shipments in zyvor.db: ${existingNames.size + imported}`);

  await zyvorDb.$disconnect();
  await mainDb.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
