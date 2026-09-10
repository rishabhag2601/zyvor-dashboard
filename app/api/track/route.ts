import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { smGet, smOk, V1_PRIORITY } from "../shipmozo/client";
import { normalizeStatus } from "../shipmozo/status";
import { classifyOrderCategories, type Category } from "@/lib/shopifyCollections";

// Public, unauthenticated order-tracking endpoint for track.zyvor.fashion.
// Zyvor-only by design (hardcoded brand, never reads the dashboard's
// active_store cookie) — must never leak: cost/margin, COD-confirmation
// internal state, seller/call-center notes, other customers' data, full
// address, or any Shipmozo credential/token.
const BRAND = "zyvor" as const;

// ---- per-IP inbound rate limit (process-local Map, same pattern as the
// short-TTL caches elsewhere in this codebase — single PM2 process). This is
// separate from lib/rateLimiter.ts, which paces OUTBOUND calls to Shipmozo;
// this one protects the endpoint itself from public scraping/enumeration. ----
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

// Sweep old IP entries so the Map doesn't grow unbounded over process lifetime.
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

// ---- short-TTL cache for live Shipmozo track-order calls, mirrors
// TRACK_CACHE_TTL_MS in app/api/shipmozo/ndr.ts ----
const LIVE_TRACK_CACHE_TTL_MS = 3 * 60_000;
const liveTrackCache = new Map<string, { at: number; data: TrackData | null }>();

interface ScanDetail {
  status?: string;
  date?: string;
  location?: string;
  remark?: string;
}
interface TrackData {
  order_id?: string;
  awb_number?: string;
  expected_delivery_date?: string | null;
  current_status?: string;
  scan_detail?: ScanDetail[];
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

interface Query {
  type: "awb" | "phone" | "invalid";
  value: string;
}

function classifyQuery(raw: string): Query {
  const trimmed = (raw || "").trim();
  const digitsOnly = trimmed.replace(/\D/g, "");

  // Indian mobile: bare 10 digits, or with a leading 0 / +91 / 91 prefix stripped.
  let phoneCandidate: string | null = null;
  if (digitsOnly.length === 10 && /^[6-9]/.test(digitsOnly)) phoneCandidate = digitsOnly;
  else if (digitsOnly.length === 11 && digitsOnly.startsWith("0")) phoneCandidate = digitsOnly.slice(1);
  else if (digitsOnly.length === 12 && digitsOnly.startsWith("91")) phoneCandidate = digitsOnly.slice(2);
  if (phoneCandidate && /^[6-9]\d{9}$/.test(phoneCandidate)) {
    return { type: "phone", value: phoneCandidate };
  }

  const awbCandidate = trimmed.replace(/\s+/g, "").toUpperCase();
  if (awbCandidate.length >= 6 && /^[A-Z0-9]+$/.test(awbCandidate)) {
    return { type: "awb", value: awbCandidate };
  }

  return { type: "invalid", value: trimmed };
}

interface SanitizedTracking {
  orderNumber: string;
  awb: string;
  courier: string | null;
  city: string | null;
  items: string[];
  status: string;
  statusLabel: string;
  expectedDelivery: string | null;
  lastUpdate: string | null;
  timeline: { statusLabel: string; date: string | null; location: string | null }[];
  categories: Category[];
  purchasedProductIds: string[];
}

async function buildTracking(
  db: ReturnType<typeof getDb>,
  shipment: { orderId: string | null; awbNumber: string | null; courier: string | null; consigneeCity: string | null; status: string; expectedDelivery: Date | null; statusUpdatedAt: Date | null; shopifyOrderName: string | null }
): Promise<SanitizedTracking | null> {
  if (!shipment.awbNumber) return null;

  // DB is the primary source — the adaptive polling cron keeps Shipment +
  // ShipmentTrackingEvent close to live (minutes-fresh), so the public page
  // doesn't need to hit Shipmozo on every request.
  const events = await db.shipmentTrackingEvent.findMany({
    where: { brand: BRAND, awbNumber: shipment.awbNumber },
    orderBy: { id: "asc" },
    take: 100,
  });

  let status = shipment.status;
  let expectedDelivery = shipment.expectedDelivery ? shipment.expectedDelivery.toISOString() : null;
  let rawEvents: { status: string | null; date: string | null; location: string | null }[] = events.map((e) => ({
    status: e.status,
    date: e.eventTime,
    location: e.location,
  }));

  // No polling data yet (brand-new shipment) — fall back to one live call,
  // short-TTL cached, funneled through the shared v1 rate-limit queue at
  // NORMAL priority so public traffic can't starve interactive dashboard use.
  if (rawEvents.length === 0) {
    const cached = liveTrackCache.get(shipment.awbNumber);
    let data: TrackData | null = null;
    if (cached && Date.now() - cached.at < LIVE_TRACK_CACHE_TTL_MS) {
      data = cached.data;
    } else {
      try {
        const resp = await smGet<TrackData>(`/track-order?awb_number=${encodeURIComponent(shipment.awbNumber)}`, BRAND, V1_PRIORITY.NORMAL);
        data = smOk(resp) ? resp.data : null;
      } catch {
        data = null;
      }
      liveTrackCache.set(shipment.awbNumber, { at: Date.now(), data });
    }
    if (data) {
      status = normalizeStatus(data.current_status);
      expectedDelivery = data.expected_delivery_date ?? expectedDelivery;
      rawEvents = (data.scan_detail ?? []).map((s) => ({ status: s.status ?? null, date: s.date ?? null, location: s.location ?? null }));
    }
  }

  // Dedupe identical scans (repeated polls can insert the same event twice).
  const seen = new Set<string>();
  const timeline = rawEvents
    .filter((e) => e.status)
    .filter((e) => {
      const key = `${e.status}|${e.date}|${e.location}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((e) => ({
      statusLabel: friendlyStatus(normalizeStatus(e.status)),
      date: e.date,
      location: e.location,
    }))
    // Sort newest-first by actual timestamp rather than trusting source
    // order — Shipmozo's live API returns scan_detail newest-first, but
    // DB-sourced ShipmentTrackingEvent rows are insertion-ordered (id asc),
    // which isn't guaranteed to match chronological order across polls.
    .sort((a, b) => parseEventDate(b.date) - parseEventDate(a.date));

  return {
    orderNumber: shipment.shopifyOrderName ?? "",
    awb: shipment.awbNumber,
    courier: shipment.courier,
    city: shipment.consigneeCity,
    items: [],
    status,
    statusLabel: friendlyStatus(status),
    expectedDelivery,
    lastUpdate: shipment.statusUpdatedAt ? shipment.statusUpdatedAt.toISOString() : null,
    timeline,
    categories: [],
    purchasedProductIds: [],
  };
}

function parseEventDate(d: string | null): number {
  if (!d) return 0;
  const t = Date.parse(d.includes("T") ? d : d.replace(" ", "T"));
  return isNaN(t) ? 0 : t;
}

interface ParsedLineItems {
  titles: string[];
  productIds: string[];
}

function parseLineItems(lineItems: string): ParsedLineItems {
  try {
    const parsed = JSON.parse(lineItems);
    if (!Array.isArray(parsed)) return { titles: [], productIds: [] };
    const items = parsed as { title?: unknown; productId?: unknown }[];
    return {
      titles: items.map((li) => String(li?.title ?? "")).filter(Boolean).slice(0, 10),
      productIds: items.map((li) => (li?.productId ? String(li.productId) : "")).filter(Boolean),
    };
  } catch {
    return { titles: [], productIds: [] };
  }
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
  const db = getDb(BRAND);

  if (q.type === "invalid") {
    return NextResponse.json({ type: "error", message: "Enter a valid tracking number or 10-digit mobile number." }, { status: 400 });
  }

  if (q.type === "awb") {
    const shipment = await db.shipment.findFirst({
      where: { brand: BRAND, awbNumber: q.value },
      select: {
        orderId: true,
        awbNumber: true,
        courier: true,
        consigneeCity: true,
        status: true,
        expectedDelivery: true,
        statusUpdatedAt: true,
        shopifyOrderName: true,
      },
    });
    if (!shipment) {
      return NextResponse.json({ type: "not_found" });
    }
    const tracking = await buildTracking(db, shipment);
    if (!tracking) return NextResponse.json({ type: "not_found" });

    if (shipment.shopifyOrderName) {
      const order = await db.order.findFirst({
        where: { brand: BRAND, name: shipment.shopifyOrderName },
        select: { lineItems: true },
      });
      if (order) {
        const parsed = parseLineItems(order.lineItems);
        tracking.items = parsed.titles;
        tracking.purchasedProductIds = parsed.productIds;
        tracking.categories = await classifyOrderCategories(parsed.productIds).catch(() => []);
      }
    }
    return NextResponse.json({ type: "single", tracking });
  }

  // q.type === "phone" — only ever matches orders whose checkout phone ends
  // in the exact digits entered; never lets a caller enumerate by order id.
  const orders = await db.order.findMany({
    where: { brand: BRAND, phone: { endsWith: q.value } },
    select: { name: true, createdAt: true, lineItems: true },
    orderBy: { createdAt: "desc" },
    take: 8,
  });

  if (orders.length === 0) {
    return NextResponse.json({ type: "not_found" });
  }

  // Caller picked a specific order from a prior "multiple" response —
  // re-verify the phone match server-side rather than trusting the client.
  // Also the fallthrough for a phone with exactly one order (skip the picker).
  const target = body.orderName ? orders.find((o) => o.name === body.orderName) : orders.length === 1 ? orders[0] : undefined;
  if (target) {
    const shipment = await db.shipment.findFirst({
      where: { brand: BRAND, shopifyOrderName: target.name },
      select: {
        orderId: true,
        awbNumber: true,
        courier: true,
        consigneeCity: true,
        status: true,
        expectedDelivery: true,
        statusUpdatedAt: true,
        shopifyOrderName: true,
      },
    });
    if (!shipment) return NextResponse.json({ type: "not_found" });
    if (!shipment.awbNumber) return NextResponse.json({ type: "not_shipped" });
    const tracking = await buildTracking(db, shipment);
    if (!tracking) return NextResponse.json({ type: "not_found" });
    const parsed = parseLineItems(target.lineItems);
    tracking.items = parsed.titles;
    tracking.purchasedProductIds = parsed.productIds;
    tracking.categories = await classifyOrderCategories(parsed.productIds).catch(() => []);
    return NextResponse.json({ type: "single", tracking });
  }
  if (body.orderName) return NextResponse.json({ type: "not_found" });

  return NextResponse.json({
    type: "multiple",
    orders: orders.map((o) => ({
      orderName: o.name,
      date: o.createdAt.toISOString(),
      items: parseLineItems(o.lineItems).titles,
    })),
  });
}
