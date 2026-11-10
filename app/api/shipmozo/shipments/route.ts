import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { getDb } from "@/lib/db";
import { getActiveBrand } from "@/lib/activeStore";
import type { StoreId } from "@/lib/stores";

// Order.lineItems is a JSON snapshot (title/quantity/productId/sku/price) taken
// at sync time. price is the per-unit selling price (discounted unit price,
// what the customer actually paid) — absent/null on orders synced before
// sync-zyvor.mjs started capturing it (backfilled separately for older rows,
// but some may still be missing if the backfill couldn't match the line item).
function parseLineItems(raw: string): { title: string; quantity: number; price: number | null }[] | null {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return arr.map((li) => ({
      title: String(li.title ?? "Item"),
      quantity: Number(li.quantity ?? 1),
      price: typeof li.price === "number" ? li.price : null,
    }));
  } catch {
    return null;
  }
}

// Shipment.orderTags is a JSON snapshot of webparex order_tags, captured at
// bulk status-sync time (see /api/shipmozo/shipments/sync).
function parseOrderTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch {
    return [];
  }
}

// COD_CONFIRMED / COD_CANCELLED tags set by GoKwik Engage's WhatsApp flow.
function codStatusFromTags(tags: string): "confirmed" | "cancelled" | null {
  let arr: string[] = [];
  try { arr = JSON.parse(tags); } catch { /* malformed, treat as no tags */ }
  if (arr.includes("COD_CONFIRMED")) return "confirmed";
  if (arr.includes("COD_CANCELLED")) return "cancelled";
  return null;
}

// ── Customer total-order-count clustering ───────────────────────────────
// A customer's full order history is grouped by EITHER normalized phone OR
// normalized email — same person may check out with different numbers but
// the same email, or vice versa — so simple single-key GROUP BY can't
// capture it. Union-find over all of the brand's local orders (ONE query,
// no per-row DB/API calls) transitively merges any orders that share a
// phone or share an email into one cluster; cluster size = that customer's
// total order count. Cached 2 min per brand — the Shipments tab can reload
// without recomputing every time. Deliberately Order-table-wide, independent
// of Shipment pagination below — a customer's order count/history can't be
// scoped to just the current page.
function normPhone(raw: string | null): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D/g, "");
  if (digits.length > 10) digits = digits.slice(-10); // strip +91/0/country code — match on last 10 digits
  return digits.length === 10 ? digits : null;
}
function normEmail(raw: string | null): string | null {
  if (!raw) return null;
  const e = raw.trim().toLowerCase();
  return e || null;
}

class DisjointSet {
  private parent: number[];
  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); }
  find(x: number): number {
    while (this.parent[x] !== x) { this.parent[x] = this.parent[this.parent[x]]; x = this.parent[x]; }
    return x;
  }
  union(a: number, b: number): void {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent[ra] = rb;
  }
}

interface ClusterOrder {
  orderName: string;
  lineItems: { title: string; quantity: number; price: number | null }[] | null;
  orderDate: string | null;
  shipmentStatus: string | null; // null = no Shipment row for this order
  rtoDelivered: boolean;
  shopifyCancelled: boolean;
}
interface ClusterData { countByName: Map<string, number>; ordersByName: Map<string, ClusterOrder[]> }

const clusterCache = new Map<string, { at: number } & ClusterData>();
const CLUSTER_CACHE_TTL_MS = 2 * 60_000;

// Same union-find pass used for the order count also feeds the Mobile
// column's hover breakdown — pulls createdAt/lineItems alongside phone/email
// in the SAME query (still one query, no per-hover fetch) and groups each
// cluster's full order list once, reused for every member's hover.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function computeCustomerOrderCounts(brand: StoreId, db: any): Promise<ClusterData> {
  const cached = clusterCache.get(brand);
  if (cached && Date.now() - cached.at < CLUSTER_CACHE_TTL_MS) return cached;

  const [allOrders, allShipments]: [
    { name: string; phone: string | null; email: string | null; createdAt: Date; lineItems: string; cancelledAt: Date | null }[],
    { shopifyOrderName: string | null; status: string; rtoDelivered: boolean }[],
  ] = await Promise.all([
    db.order.findMany({ where: { brand }, select: { name: true, phone: true, email: true, createdAt: true, lineItems: true, cancelledAt: true } }),
    // Feeds the hover's per-order shipment status. One Shipment per order name
    // today; if a rebooked order ever has two, the last one read wins.
    db.shipment.findMany({ where: { brand, shopifyOrderName: { not: null } }, select: { shopifyOrderName: true, status: true, rtoDelivered: true } }),
  ]);
  const shipmentByName = new Map<string, { status: string; rtoDelivered: boolean }>();
  for (const sh of allShipments) if (sh.shopifyOrderName) shipmentByName.set(sh.shopifyOrderName, sh);

  const dsu = new DisjointSet(allOrders.length);
  const phoneFirst = new Map<string, number>();
  const emailFirst = new Map<string, number>();
  allOrders.forEach((o, i) => {
    const p = normPhone(o.phone);
    const e = normEmail(o.email);
    if (p) { const prev = phoneFirst.get(p); if (prev !== undefined) dsu.union(prev, i); else phoneFirst.set(p, i); }
    if (e) { const prev = emailFirst.get(e); if (prev !== undefined) dsu.union(prev, i); else emailFirst.set(e, i); }
  });

  const rootOf = allOrders.map((_, i) => dsu.find(i));
  const clusterMembers = new Map<number, ClusterOrder[]>();
  allOrders.forEach((o, i) => {
    const r = rootOf[i];
    const arr = clusterMembers.get(r) ?? [];
    const sh = shipmentByName.get(o.name);
    arr.push({
      orderName: o.name,
      lineItems: parseLineItems(o.lineItems),
      orderDate: o.createdAt ? o.createdAt.toISOString() : null,
      shipmentStatus: sh?.status ?? null,
      rtoDelivered: sh?.rtoDelivered ?? false,
      shopifyCancelled: !!o.cancelledAt,
    });
    clusterMembers.set(r, arr);
  });
  for (const members of clusterMembers.values()) {
    members.sort((a, b) => (b.orderDate ?? "").localeCompare(a.orderDate ?? "")); // newest first
  }

  const countByName = new Map<string, number>();
  const ordersByName = new Map<string, ClusterOrder[]>();
  allOrders.forEach((o, i) => {
    const members = clusterMembers.get(rootOf[i]) ?? [];
    countByName.set(o.name, members.length);
    ordersByName.set(o.name, members);
  });

  const result: { at: number } & ClusterData = { at: Date.now(), countByName, ordersByName };
  clusterCache.set(brand, result);
  return result;
}

const NONE_VALUE = "__NONE__"; // must match the sentinel in app/[store]/shipping/page.tsx
const PARTIAL_PAID = "PARTIAL_PAID"; // Type filter value for COD + PPCOD tag, must match page.tsx

function csvParam(v: string | null): string[] {
  if (!v) return [];
  return v.split(",").map((s) => s.trim()).filter(Boolean);
}

// Mirrors isAutoConfirmed/effectiveCodStatus/effectiveCallOutcome in
// app/[store]/shipping/page.tsx exactly — those functions compute the
// DISPLAYED (effective) codStatus/call1/call2 values from render-time
// overrides (PREPAID/PPCOD auto-confirm, COD_CANCELLED forcing 1st Call to
// ORDER_CANCEL) that are never written back to the DB. Filtering on the raw
// DB fields instead of these SQL equivalents would wrongly bucket
// auto-confirmed/COD_CANCELLED-forced rows under "Not Set". If those page.tsx
// functions change, these CASE expressions must change too.
// ai."outcome" IN ('confirmed'/'cancelled'/'exhausted'/'wrong_person'/NULL) —
// mirrors lib/voiceAgent/aiCallingShared.ts's isAiConfirmed/isAiCancelled
// (an AiCallOrder row can be NULL — no LEFT JOIN match — for any order never
// in the AI Calling queue, same as c1./c2. above).
const IS_AI_CONFIRMED_SQL = `(ai."outcome" = 'confirmed')`;
const IS_AI_CANCELLED_SQL = `(ai."outcome" IN ('cancelled', 'exhausted'))`;
// RTO-risk partial confirm (2026-09-16) — mirrors aiCallingShared.ts's
// isAiPendingReview. Call1-only override (see EFFECTIVE_CALL1_SQL below);
// deliberately excluded from IS_AI_CONFIRMED_SQL/IS_AUTO_CONFIRMED_SQL so it
// never ship-queue-confirms, and from IS_AI_CANCELLED_SQL so it's never
// treated as a cancel either — held for manual review via 2nd Call instead.
const IS_AI_PENDING_REVIEW_SQL = `(ai."outcome" = 'confirmed_partial')`;
// Towish: every order counts as confirmed (prepaid / partly paid) — mirrors
// isAutoConfirmed() in app/[store]/shipping/page.tsx.
const IS_AUTO_CONFIRMED_SQL = `(s."brand" = 'towish' OR s."paymentType" = 'PREPAID' OR s."orderTags" LIKE '%"PPCOD"%' OR ${IS_AI_CONFIRMED_SQL})`;
const COD_STATUS_DERIVED_SQL = `(CASE WHEN o."tags" LIKE '%"COD_CONFIRMED"%' THEN 'confirmed' WHEN o."tags" LIKE '%"COD_CANCELLED"%' THEN 'cancelled' ELSE NULL END)`;
const EFFECTIVE_COD_STATUS_SQL = `(CASE WHEN ${IS_AUTO_CONFIRMED_SQL} THEN 'confirmed' ELSE COALESCE(${COD_STATUS_DERIVED_SQL}, '${NONE_VALUE}') END)`;
// AI-cancel applies to BOTH call1 and call2 unconditionally (real cancel
// already fired by the time this outcome exists — see CLAUDE.md's AI
// Calling section, fixed 2026-09-16); a COD_CANCELLED tag stays call1-only
// (2nd Call left actionable for a real manual cancel) — same asymmetry as
// app/[store]/shipping/page.tsx's effectiveCallOutcome, which this mirrors.
const EFFECTIVE_CALL1_SQL = `(CASE WHEN ${IS_AUTO_CONFIRMED_SQL} THEN 'ORDER_CONFIRMED' WHEN ${IS_AI_CANCELLED_SQL} THEN 'ORDER_CANCEL' WHEN ${IS_AI_PENDING_REVIEW_SQL} THEN 'ORDER_CONFIRMED' WHEN ${COD_STATUS_DERIVED_SQL} = 'cancelled' THEN 'ORDER_CANCEL' ELSE COALESCE(c1."outcome", '${NONE_VALUE}') END)`;
const EFFECTIVE_CALL2_SQL = `(CASE WHEN ${IS_AUTO_CONFIRMED_SQL} THEN 'ORDER_CONFIRMED' WHEN ${IS_AI_CANCELLED_SQL} THEN 'ORDER_CANCEL' ELSE COALESCE(c2."outcome", '${NONE_VALUE}') END)`;

// List Shipmozo shipments for the active brand, server-side paginated and
// filtered (2026-08-26 rebuild — was "load all ~1,089 rows, filter
// client-side", a real browser problem once the table grows 10x).
//
// Filtering/sorting runs as raw SQL joining Shipment/Order/OrderCall by
// shopifyOrderName (there's no Prisma relation between them — always been a
// manual app-level join, see computeCustomerOrderCounts above). Only `id`s
// come out of that query; the actual row hydration below reuses the exact
// same batched-join code the old unpaginated handler used, just scoped to
// the current page's ~50 names instead of all of them.
export async function GET(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);

  const page = Math.max(1, parseInt(req.nextUrl.searchParams.get("page") ?? "1", 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(req.nextUrl.searchParams.get("limit") ?? "50", 10) || 50));

  const search = (req.nextUrl.searchParams.get("search") ?? "").trim();
  const orderText = (req.nextUrl.searchParams.get("orderText") ?? "").trim();
  const customerText = (req.nextUrl.searchParams.get("customerText") ?? "").trim();
  const mobileText = (req.nextUrl.searchParams.get("mobileText") ?? "").trim();
  const shipmozoIdText = (req.nextUrl.searchParams.get("shipmozoIdText") ?? "").trim();
  const awbText = (req.nextUrl.searchParams.get("awbText") ?? "").trim();
  const item = (req.nextUrl.searchParams.get("item") ?? "").trim();

  const status = csvParam(req.nextUrl.searchParams.get("status"));
  const paymentType = csvParam(req.nextUrl.searchParams.get("paymentType"));
  const orderTags = csvParam(req.nextUrl.searchParams.get("orderTags"));
  const courier = csvParam(req.nextUrl.searchParams.get("courier"));
  const codStatus = csvParam(req.nextUrl.searchParams.get("codStatus"));
  const call1 = csvParam(req.nextUrl.searchParams.get("call1"));
  const call2 = csvParam(req.nextUrl.searchParams.get("call2"));
  const trackingBroken = csvParam(req.nextUrl.searchParams.get("trackingBroken"));
  const orderCount = csvParam(req.nextUrl.searchParams.get("orderCount"));
  const aiCall = csvParam(req.nextUrl.searchParams.get("aiCall"));

  const orderDateFilterOn = req.nextUrl.searchParams.get("orderDateFilterOn") === "1";
  const dateFrom = req.nextUrl.searchParams.get("dateFrom");
  const dateTo = req.nextUrl.searchParams.get("dateTo");

  const conditions: Prisma.Sql[] = [
    Prisma.sql`s."brand" = ${brand}`,
    Prisma.sql`s."provider" = 'shipmozo'`,
  ];

  if (search) {
    const like = `%${search}%`;
    conditions.push(Prisma.sql`(
      o."customerName" LIKE ${like} OR o."phone" LIKE ${like} OR s."awbNumber" LIKE ${like}
      OR s."shopifyOrderName" LIKE ${like} OR s."orderId" LIKE ${like} OR s."courier" LIKE ${like}
    )`);
  }
  if (orderText) conditions.push(Prisma.sql`s."shopifyOrderName" LIKE ${`%${orderText}%`}`);
  if (customerText) conditions.push(Prisma.sql`o."customerName" LIKE ${`%${customerText}%`}`);
  if (mobileText) conditions.push(Prisma.sql`o."phone" LIKE ${`%${mobileText}%`}`);
  if (shipmozoIdText) conditions.push(Prisma.sql`s."orderId" LIKE ${`%${shipmozoIdText}%`}`);
  if (awbText) conditions.push(Prisma.sql`s."awbNumber" LIKE ${`%${awbText}%`}`);
  // lineItems is a JSON array snapshot on Order — matches Confirmed Shipment's
  // "contains this item" semantics (a multi-item order still matches if ANY
  // of its lines has this title), via the same LIKE-on-serialized-JSON
  // technique orderTags already uses above.
  if (item) conditions.push(Prisma.sql`o."lineItems" LIKE ${`%"title":"${item}"%`}`);

  if (status.length) conditions.push(Prisma.sql`s."status" IN (${Prisma.join(status)})`);
  if (paymentType.length) {
    // PARTIAL_PAID = COD with the Shopify tag PPCOD (shown as "Partial Paid"
    // in the Type column), so plain COD leaves those orders out.
    const real = paymentType.filter((v) => v !== NONE_VALUE && v !== PARTIAL_PAID && v !== "COD");
    const wantsNone = paymentType.includes(NONE_VALUE);
    const parts: Prisma.Sql[] = [];
    if (paymentType.includes("COD")) parts.push(Prisma.sql`(s."paymentType" = 'COD' AND (s."orderTags" IS NULL OR s."orderTags" NOT LIKE '%"PPCOD"%'))`);
    if (paymentType.includes(PARTIAL_PAID)) parts.push(Prisma.sql`(s."paymentType" = 'COD' AND s."orderTags" LIKE '%"PPCOD"%')`);
    if (real.length) parts.push(Prisma.sql`s."paymentType" IN (${Prisma.join(real)})`);
    if (wantsNone) parts.push(Prisma.sql`s."paymentType" IS NULL`);
    conditions.push(Prisma.sql`(${Prisma.join(parts, " OR ")})`);
  }
  if (orderTags.length) {
    const parts = orderTags.map((t) => Prisma.sql`s."orderTags" LIKE ${`%"${t}"%`}`);
    conditions.push(Prisma.sql`(${Prisma.join(parts, " OR ")})`);
  }
  if (courier.length) {
    const real = courier.filter((v) => v !== NONE_VALUE);
    const wantsNone = courier.includes(NONE_VALUE);
    const parts: Prisma.Sql[] = [];
    if (real.length) parts.push(Prisma.sql`s."courier" IN (${Prisma.join(real)})`);
    if (wantsNone) parts.push(Prisma.sql`s."courier" IS NULL`);
    conditions.push(Prisma.sql`(${Prisma.join(parts, " OR ")})`);
  }
  if (codStatus.length) conditions.push(Prisma.sql`${Prisma.raw(EFFECTIVE_COD_STATUS_SQL)} IN (${Prisma.join(codStatus)})`);
  if (call1.length) conditions.push(Prisma.sql`${Prisma.raw(EFFECTIVE_CALL1_SQL)} IN (${Prisma.join(call1)})`);
  if (call2.length) conditions.push(Prisma.sql`${Prisma.raw(EFFECTIVE_CALL2_SQL)} IN (${Prisma.join(call2)})`);
  if (trackingBroken.length) {
    const parts: Prisma.Sql[] = [];
    if (trackingBroken.includes("yes")) parts.push(Prisma.sql`s."trackingBroken" = 1`);
    if (trackingBroken.includes("no")) parts.push(Prisma.sql`s."trackingBroken" = 0`);
    if (parts.length) conditions.push(Prisma.sql`(${Prisma.join(parts, " OR ")})`);
  }
  // Mobile column's "N orders" count filter — the count itself is computed
  // in JS (union-find over the whole brand's Order table, see
  // computeCustomerOrderCounts above), not a SQL column, so "count == N" is
  // applied as an IN-list of the order names whose cluster size matches one
  // of the requested counts (cached 2 min, same call the row-hydration
  // Promise.all below reuses — no duplicate cost on a cache hit).
  if (orderCount.length) {
    const { countByName } = await computeCustomerOrderCounts(brand, db);
    const wanted = new Set(orderCount.map((v) => Number(v)).filter((n) => Number.isFinite(n) && n > 0));
    const matchingNames = [...countByName.entries()].filter(([, c]) => wanted.has(c)).map(([name]) => name);
    conditions.push(matchingNames.length ? Prisma.sql`s."shopifyOrderName" IN (${Prisma.join(matchingNames)})` : Prisma.sql`1 = 0`);
  }
  // AI Call column's outcome filter — matches formatAiCallLabel's own
  // categories (aiCallingShared.ts): real terminal outcomes stored on
  // AiCallOrder.outcome, plus two pseudo-values this SQL derives itself:
  // "not_reachable" (a row exists, still in-progress, at least one
  // not_reachable/unclear attempt so far) and NONE_VALUE (no AiCallOrder row
  // at all — displays as "—", order was never in the AI-calling queue).
  if (aiCall.length) {
    const real = aiCall.filter((v) => v !== NONE_VALUE && v !== "not_reachable");
    const wantsNotReachable = aiCall.includes("not_reachable");
    const wantsNone = aiCall.includes(NONE_VALUE);
    const parts: Prisma.Sql[] = [];
    if (real.length) parts.push(Prisma.sql`ai."outcome" IN (${Prisma.join(real)})`);
    if (wantsNotReachable) parts.push(Prisma.sql`(ai."outcome" IS NULL AND ai."attempts" > 0)`);
    if (wantsNone) parts.push(Prisma.sql`ai."orderName" IS NULL`);
    if (parts.length) conditions.push(Prisma.sql`(${Prisma.join(parts, " OR ")})`);
  }
  if (orderDateFilterOn && dateFrom && dateTo) {
    // Mirrors toISTDate() in lib/format.ts (UTC+5:30 then date-slice).
    conditions.push(Prisma.sql`date(o."createdAt", '+330 minutes') BETWEEN ${dateFrom} AND ${dateTo}`);
  }

  const whereSql = Prisma.join(conditions, " AND ");
  const joinSql = Prisma.sql`
    FROM "Shipment" s
    LEFT JOIN "Order" o ON o."name" = s."shopifyOrderName" AND o."brand" = ${brand}
    LEFT JOIN "OrderCall" c1 ON c1."orderName" = s."shopifyOrderName" AND c1."brand" = ${brand} AND c1."callNumber" = 1
    LEFT JOIN "OrderCall" c2 ON c2."orderName" = s."shopifyOrderName" AND c2."brand" = ${brand} AND c2."callNumber" = 2
    LEFT JOIN "AiCallOrder" ai ON ai."orderName" = s."shopifyOrderName" AND ai."brand" = ${brand}
    WHERE ${whereSql}
  `;

  const countRows = await db.$queryRaw<{ n: bigint | number }[]>(
    Prisma.sql`SELECT COUNT(*) as n ${joinSql}`,
  );
  const total = Number(countRows[0]?.n ?? 0);
  const pages = Math.max(1, Math.ceil(total / limit));
  const offset = (page - 1) * limit;

  const idRows = await db.$queryRaw<{ id: number }[]>(Prisma.sql`
    SELECT s."id" as id ${joinSql}
    ORDER BY CAST(REPLACE(REPLACE(s."shopifyOrderName", '#', ''), 'ZYV-', '') AS INTEGER) DESC
    LIMIT ${limit} OFFSET ${offset}
  `);
  const pageIds = idRows.map((r) => Number(r.id));

  if (pageIds.length === 0) {
    return NextResponse.json({ rows: [], total, page, pages });
  }

  const shipments = await db.shipment.findMany({ where: { id: { in: pageIds } } });
  const shipmentById = new Map(shipments.map((s) => [s.id, s]));

  const names = shipments.map((s) => s.shopifyOrderName).filter(Boolean) as string[];
  // Delivery-place pre-join (name-hover tooltip, Shipments tab) — one batched,
  // indexed lookup per page load, not per hover. See prisma/schema.prisma's
  // Pincode model for why district (not the raw post-office name) is "place".
  const pincodes = [...new Set(shipments.map((s) => s.consigneePinCode).filter(Boolean) as string[])];
  const [orders, calls, comments, { countByName, ordersByName }, pincodeRows, aiCalls] = await Promise.all([
    names.length
      ? db.order.findMany({ where: { name: { in: names } }, select: { name: true, customerName: true, phone: true, tags: true, createdAt: true, lineItems: true } })
      : Promise.resolve([]),
    names.length
      ? db.orderCall.findMany({ where: { brand, orderName: { in: names } } })
      : Promise.resolve([]),
    names.length
      ? db.orderComment.findMany({ where: { brand, orderName: { in: names } } })
      : Promise.resolve([]),
    computeCustomerOrderCounts(brand, db),
    pincodes.length
      ? db.pincode.findMany({ where: { pincode: { in: pincodes } }, select: { pincode: true, district: true } })
      : Promise.resolve([]),
    names.length
      ? db.aiCallOrder.findMany({ where: { brand, orderName: { in: names } } })
      : Promise.resolve([]),
  ]);
  const orderMap = Object.fromEntries(orders.map((o) => [o.name, o]));
  const callMap: Record<string, { call1?: typeof calls[number]; call2?: typeof calls[number] }> = {};
  for (const c of calls) {
    (callMap[c.orderName] ??= {})[c.callNumber === 1 ? "call1" : "call2"] = c;
  }
  const commentMap = Object.fromEntries(comments.map((c) => [c.orderName, c]));
  const placeByPincode = new Map(pincodeRows.map((p) => [p.pincode, p.district]));
  const aiCallMap = Object.fromEntries(aiCalls.map((a) => [a.orderName, a]));

  const result = pageIds
    .map((id) => shipmentById.get(id))
    .filter((s): s is NonNullable<typeof s> => Boolean(s))
    .map((s) => {
      const o = s.shopifyOrderName ? orderMap[s.shopifyOrderName] : undefined;
      const c = s.shopifyOrderName ? callMap[s.shopifyOrderName] : undefined;
      const comment = s.shopifyOrderName ? commentMap[s.shopifyOrderName] : undefined;
      const aiCall = s.shopifyOrderName ? aiCallMap[s.shopifyOrderName] : undefined;
      return {
        ...s,
        // Expose a provider-agnostic id the UI can key on.
        trackingId: s.orderId ?? s.bigshipOrderId,
        customerName: o?.customerName ?? null,
        customerPhone: o?.phone ?? null,
        codStatus: o ? codStatusFromTags(o.tags) : null,
        orderCreatedAt: o?.createdAt ?? null,
        lineItems: o ? parseLineItems(o.lineItems) : null,
        orderTags: parseOrderTags(s.orderTags),
        customerOrderCount: s.shopifyOrderName ? (countByName.get(s.shopifyOrderName) ?? 1) : null,
        customerOrders: s.shopifyOrderName ? (ordersByName.get(s.shopifyOrderName) ?? null) : null,
        call1: c?.call1 ? { outcome: c.call1.outcome, calledAt: c.call1.calledAt } : null,
        call2: c?.call2 ? { outcome: c.call2.outcome, calledAt: c.call2.calledAt } : null,
        comment: comment?.comment ?? null,
        aiCall: aiCall ? { outcome: aiCall.outcome, attempts: aiCall.attempts, outcomeAttempt: aiCall.outcomeAttempt, lastCalledAt: aiCall.lastCalledAt } : null,
        // District via Pincode table when available; falls back to the raw
        // consignee city/state captured directly on the shipment at sync
        // time when the Pincode reference table has no match for this
        // pincode (e.g. table not yet (re-)seeded — see import-pincodes.mjs).
        place: (s.consigneePinCode ? placeByPincode.get(s.consigneePinCode) : undefined)
          ?? s.consigneeCity
          ?? s.consigneeState
          ?? null,
      };
    });

  return NextResponse.json({ rows: result, total, page, pages });
}

// Manually link/create a Shipmozo shipment row (without pushing to Shipmozo).
// If `id` is provided, updates that specific row (e.g. setting orderId on a fetched order).
// Otherwise upserts by orderId.
export async function POST(req: NextRequest) {
  const brand = await getActiveBrand();
  const db = getDb(brand);
  const body = await req.json();
  const { id, orderId, shopifyOrderName, awbNumber, courier, orderDate, referenceId } = body;

  if (id) {
    // Update existing row by primary key.
    const shipment = await db.shipment.update({
      where: { id: Number(id) },
      data: {
        ...(orderId !== undefined ? { orderId } : {}),
        ...(shopifyOrderName !== undefined ? { shopifyOrderName } : {}),
        ...(awbNumber !== undefined ? { awbNumber } : {}),
        ...(courier !== undefined ? { courier } : {}),
        ...(orderDate ? { orderDate: new Date(orderDate) } : {}),
        ...(referenceId !== undefined ? { referenceId } : {}),
      },
    });
    return NextResponse.json({ shipment });
  }

  if (!orderId) {
    return NextResponse.json({ error: "orderId required" }, { status: 400 });
  }
  const shipment = await db.shipment.upsert({
    where: { orderId },
    create: {
      brand,
      provider: "shipmozo",
      orderId,
      referenceId: referenceId ?? orderId,
      shopifyOrderName: shopifyOrderName ?? null,
      awbNumber: awbNumber ?? null,
      courier: courier ?? null,
      orderDate: orderDate ? new Date(orderDate) : null,
    },
    update: {
      shopifyOrderName: shopifyOrderName ?? undefined,
      awbNumber: awbNumber ?? undefined,
      courier: courier ?? undefined,
      orderDate: orderDate ? new Date(orderDate) : undefined,
    },
  });
  return NextResponse.json({ shipment });
}

export async function DELETE(req: NextRequest) {
  const id = parseInt(req.nextUrl.searchParams.get("id") ?? "", 10);
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const brand = await getActiveBrand();
  const db = getDb(brand);
  await db.shipment.delete({ where: { id } });
  return NextResponse.json({ ok: true });
}
