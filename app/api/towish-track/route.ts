import { NextRequest, NextResponse } from "next/server";
import { getAdminContext } from "@/lib/shopify";
import { getTowishWebparexToken, towishWebparexFetch, WEBPAREX_BASE, WEBPAREX_TRACK_ENDPOINT, WEBPAREX_PRIORITY, isTowishWebparexConfigured } from "@/lib/webparexTowish";
import { normalizeStatus } from "../shipmozo/status";
import { classifyOrderCategories, type Category } from "@/lib/towishCollections";

// Public, unauthenticated order-tracking endpoint for track.towish.in.
// Towish-only by design (hardcoded brand) — a standalone sibling of
// app/api/track/route.ts (Zyvor's), not a shared module: Towish has no
// 5-minute Shopify/Shipmozo sync cron keeping a local DB fresh (Zyvor does),
// so this never reads the local Order/Shipment tables at all. Every lookup
// goes live:
//   - AWB entered directly -> Towish's own webparex track-order endpoint
//     (lib/webparexTowish.ts, auto-refreshing token, seller sub 54797).
//   - Mobile number -> live Shopify Admin API customer search (Towish's own
//     store creds), which also carries the Shopify Fulfillment's own
//     trackingInfo (Shipmozo pushes AWB/courier/url straight into Shopify's
//     fulfillment on booking) -> then enriched with the same webparex
//     track-order call for a full scan timeline.
// Must never leak: cost/margin, other customers' data, full address, or any
// Shipmozo/Shopify credential/token.
const BRAND = "towish" as const;

// ---- per-IP inbound rate limit — separate Map instance from Zyvor's
// app/api/track/route.ts (this is a different module, own process-local
// state), same policy. ----
const RATE_LIMIT_WINDOW_MS = 10 * 60_000;
const RATE_LIMIT_MAX = 20;
const ipHits = new Map<string, number[]>();

function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const hits = (ipHits.get(ip) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (hits.length >= RATE_LIMIT_MAX) {
    ipHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(ip, hits);
  return true;
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, hits] of ipHits) {
    const fresh = hits.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    if (fresh.length === 0) ipHits.delete(ip);
    else ipHits.set(ip, fresh);
  }
}, RATE_LIMIT_WINDOW_MS).unref?.();

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim();
  return req.headers.get("x-real-ip") || "unknown";
}

// ---- short-TTL cache for live webparex track-order calls ----
const LIVE_TRACK_CACHE_TTL_MS = 3 * 60_000;
const liveTrackCache = new Map<string, { at: number; data: WebparexTrackRow | null }>();

// ---- short-TTL cache for the Shopify customer-by-phone lookup, so a fast
// double-submit or the "pick an order" round trip doesn't re-hit Shopify ----
const PHONE_LOOKUP_CACHE_TTL_MS = 2 * 60_000;
const phoneLookupCache = new Map<string, { at: number; orders: ShopifyOrderRow[] }>();

interface WebparexTrackScan {
  date?: string;
  time?: string;
  location?: string;
  status?: string;
}
interface WebparexTrackBrief {
  status?: string;
  date?: string;
  time?: string;
}
interface WebparexTrackRow {
  courier?: string;
  awb_number?: string;
  order_id?: string;
  current_status?: string;
  expected_delivery_date?: string | null;
  brief_details?: WebparexTrackBrief[];
  scan?: WebparexTrackScan[];
}
interface WebparexTrackResponse {
  result?: string;
  status?: string;
  message?: string;
  data?: WebparexTrackRow[];
}

const STATUS_LABELS: Record<string, string> = {
  pending: "Order placed",
  pickup_scheduled: "Pickup scheduled",
  picked_up: "Picked up by courier",
  in_transit: "In transit",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  rto: "Returned to origin",
  cancelled: "Cancelled",
};

function friendlyStatus(status: string): string {
  return STATUS_LABELS[status] ?? status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

async function fetchWebparexTrack(awb: string): Promise<WebparexTrackRow | null> {
  const cached = liveTrackCache.get(awb);
  if (cached && Date.now() - cached.at < LIVE_TRACK_CACHE_TTL_MS) return cached.data;
  try {
    const token = await getTowishWebparexToken();
    const params = new URLSearchParams({ awb_number: awb, refresh: "false", from: "WEB" });
    const resp = await towishWebparexFetch<WebparexTrackResponse>(`${WEBPAREX_BASE}${WEBPAREX_TRACK_ENDPOINT}?${params.toString()}`, { method: "GET" }, token, { priority: WEBPAREX_PRIORITY.NORMAL });
    const row = resp.data?.[0] ?? null;
    liveTrackCache.set(awb, { at: Date.now(), data: row });
    return row;
  } catch (err) {
    console.error("[towish-track] webparex track-order failed:", err instanceof Error ? err.message : err);
    liveTrackCache.set(awb, { at: Date.now(), data: null });
    return null;
  }
}

interface SanitizedTracking {
  orderNumber: string | null;
  awb: string;
  courier: string | null;
  items: string[];
  status: string;
  statusLabel: string;
  expectedDelivery: string | null;
  timeline: { statusLabel: string; date: string | null; location: string | null }[];
  categories: Category[];
  purchasedProductIds: string[];
}

function buildTimelineFromWebparex(row: WebparexTrackRow | null): { statusLabel: string; date: string | null; location: string | null }[] {
  if (!row) return [];
  const scans = row.scan ?? [];
  const seen = new Set<string>();
  return scans
    .filter((s) => s.status)
    .filter((s) => {
      const key = `${s.status}|${s.date}|${s.time}|${s.location}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((s) => ({
      statusLabel: friendlyStatus(normalizeStatus(s.status)),
      date: s.date ? (s.time ? `${s.date} ${s.time}` : s.date) : null,
      location: s.location ?? null,
    }));
  // webparex's `scan` array is already newest-first (confirmed live for
  // Zyvor's identical endpoint) — no re-sort needed.
}

// ---- Shopify side: order lookup by phone, via Customer search (the only
// Shopify search field confirmed live to exact-match a phone number — Order's
// own `phone:` search field silently no-ops instead of filtering, confirmed
// live 2026-09-05) ----
interface ShopifyOrderRow {
  name: string;
  createdAt: string;
  lineItemTitles: string[];
  lineItemProductIds: string[];
  trackingNumber: string | null;
  trackingCompany: string | null;
  trackingUrl: string | null;
  fulfillmentStatus: string | null;
}

function normalizePhoneForSearch(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  let indianDigits: string | null = null;
  if (digits.length === 10 && /^[6-9]/.test(digits)) indianDigits = digits;
  else if (digits.length === 11 && digits.startsWith("0")) indianDigits = digits.slice(1);
  else if (digits.length === 12 && digits.startsWith("91")) indianDigits = digits.slice(2);
  if (!indianDigits || !/^[6-9]\d{9}$/.test(indianDigits)) return null;
  return `+91${indianDigits}`;
}

async function lookupOrdersByPhone(phoneE164: string): Promise<ShopifyOrderRow[]> {
  const cached = phoneLookupCache.get(phoneE164);
  if (cached && Date.now() - cached.at < PHONE_LOOKUP_CACHE_TTL_MS) return cached.orders;

  const ctx = await getAdminContext(BRAND);
  if (!ctx) return [];

  const gql = `{
    customers(first: 3, query: "phone:${phoneE164}") {
      edges { node {
        phone
        orders(first: 8, sortKey: CREATED_AT, reverse: true) {
          edges { node {
            name createdAt displayFulfillmentStatus
            lineItems(first: 10) { edges { node { title quantity product { id } } } }
            fulfillments(first: 3) { trackingInfo { number url company } }
          } }
        }
      } }
    }
  }`;
  const res = await fetch(`https://${ctx.domain}/admin/api/2024-01/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": ctx.token, "Content-Type": "application/json" },
    body: JSON.stringify({ query: gql }),
  });
  const data = await res.json();
  const customers = data?.data?.customers?.edges ?? [];

  const orders: ShopifyOrderRow[] = [];
  for (const { node: customer } of customers) {
    // Defense in depth — Shopify's phone: search is a match_phrase, not
    // guaranteed exact; only trust a customer whose stored phone equals
    // exactly what was searched (digits-normalized both sides).
    const customerDigits = (customer.phone ?? "").replace(/\D/g, "");
    const searchedDigits = phoneE164.replace(/\D/g, "");
    if (!customerDigits.endsWith(searchedDigits.slice(-10))) continue;
    for (const { node: o } of customer.orders?.edges ?? []) {
      const li = o.lineItems?.edges ?? [];
      const tracking = o.fulfillments?.[0]?.trackingInfo?.[0];
      orders.push({
        name: o.name,
        createdAt: o.createdAt,
        lineItemTitles: li.map((e: { node: { title: string } }) => e.node.title),
        lineItemProductIds: li.map((e: { node: { product: { id: string } | null } }) => e.node.product?.id?.split("/").pop() ?? "").filter(Boolean),
        trackingNumber: tracking?.number ?? null,
        trackingCompany: tracking?.company ?? null,
        trackingUrl: tracking?.url ?? null,
        fulfillmentStatus: o.displayFulfillmentStatus ?? null,
      });
    }
  }
  orders.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  phoneLookupCache.set(phoneE164, { at: Date.now(), orders });
  return orders;
}

async function buildTrackingForOrder(order: ShopifyOrderRow): Promise<{ type: "single"; tracking: SanitizedTracking } | { type: "not_shipped" }> {
  if (!order.trackingNumber) return { type: "not_shipped" };

  const webparexRow = isTowishWebparexConfigured() ? await fetchWebparexTrack(order.trackingNumber) : null;
  const status = webparexRow?.current_status ? normalizeStatus(webparexRow.current_status) : order.fulfillmentStatus === "FULFILLED" ? "picked_up" : "pending";
  const categories = await classifyOrderCategories(order.lineItemProductIds).catch(() => [] as Category[]);

  return {
    type: "single",
    tracking: {
      orderNumber: order.name,
      awb: order.trackingNumber,
      courier: webparexRow?.courier ?? order.trackingCompany,
      items: order.lineItemTitles,
      status,
      statusLabel: friendlyStatus(status),
      expectedDelivery: webparexRow?.expected_delivery_date ?? null,
      timeline: buildTimelineFromWebparex(webparexRow),
      categories,
      purchasedProductIds: order.lineItemProductIds,
    },
  };
}

interface Query {
  type: "awb" | "phone" | "invalid";
  value: string;
}

function classifyQuery(raw: string): Query {
  const trimmed = (raw || "").trim();
  const phone = normalizePhoneForSearch(trimmed);
  if (phone) return { type: "phone", value: phone };

  const awbCandidate = trimmed.replace(/\s+/g, "").toUpperCase();
  if (awbCandidate.length >= 6 && /^[A-Z0-9]+$/.test(awbCandidate)) {
    return { type: "awb", value: awbCandidate };
  }
  return { type: "invalid", value: trimmed };
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  if (!checkRateLimit(ip)) {
    return NextResponse.json({ type: "error", message: "Too many requests. Please try again in a few minutes." }, { status: 429 });
  }

  let body: { query?: string; orderName?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ type: "error", message: "Invalid request." }, { status: 400 });
  }

  const q = classifyQuery(body.query ?? "");

  if (q.type === "invalid") {
    return NextResponse.json({ type: "error", message: "Enter a valid tracking number or 10-digit mobile number." }, { status: 400 });
  }

  if (q.type === "awb") {
    if (!isTowishWebparexConfigured()) {
      return NextResponse.json({ type: "error", message: "Tracking is temporarily unavailable. Please try again shortly." }, { status: 503 });
    }
    const row = await fetchWebparexTrack(q.value);
    if (!row) return NextResponse.json({ type: "not_found" });
    const status = normalizeStatus(row.current_status);
    const tracking: SanitizedTracking = {
      orderNumber: null,
      awb: q.value,
      courier: row.courier ?? null,
      items: [],
      status,
      statusLabel: friendlyStatus(status),
      expectedDelivery: row.expected_delivery_date ?? null,
      timeline: buildTimelineFromWebparex(row),
      categories: [],
      purchasedProductIds: [],
    };
    return NextResponse.json({ type: "single", tracking });
  }

  // q.type === "phone"
  const orders = await lookupOrdersByPhone(q.value);
  if (orders.length === 0) return NextResponse.json({ type: "not_found" });

  const target = body.orderName ? orders.find((o) => o.name === body.orderName) : orders.length === 1 ? orders[0] : undefined;
  if (target) {
    const result = await buildTrackingForOrder(target);
    return NextResponse.json(result);
  }
  if (body.orderName) return NextResponse.json({ type: "not_found" });

  return NextResponse.json({
    type: "multiple",
    orders: orders.map((o) => ({ orderName: o.name, date: o.createdAt, items: o.lineItemTitles })),
  });
}
