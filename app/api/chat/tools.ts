// Read-only tools for the chat agent. Every specific-record question routes
// through one of these instead of the LIVE DB SNAPSHOT text block, so the
// model answers from an exact fetched record rather than a summary that can
// omit rows. No writes, no actions — pure lookups, scoped to one brand.
import { orderNameCandidates, orderNumberOf } from "@/lib/orderName";
import { getDb } from "../../../lib/db";
import type { StoreId } from "../../../lib/stores";
import { smGet, smOk, type SmResponse } from "../shipmozo/client";

interface TrackData {
  order_id?: string;
  awb_number?: string;
  courier?: string;
  order_status?: string;
  expected_delivery_date?: string | null;
  current_status?: string;
  status_time?: string | null;
  scan_detail?: { date?: string; status?: string; location?: string }[];
}

export const CHAT_TOOLS = [
  {
    name: "getOrder",
    description:
      "Look up ONE order by Shopify order name (e.g. #1190), Shipmozo order ID, or AWB number. Returns the full record: customer, amount, financial/fulfillment status, courier, payment type, shipment status, and sync timestamp. Call this first for any question naming a specific order.",
    input_schema: {
      type: "object" as const,
      properties: { query: { type: "string", description: "Order name (#1190), Shipmozo order_id, or AWB number" } },
      required: ["query"],
    },
  },
  {
    name: "getLiveShipmentStatus",
    description:
      "Get the CURRENT shipment status for an AWB. Returns BOTH the dashboard's last-synced DB status and a live Shipmozo tracking call. Use for any 'status of', 'where is', or 'has it been delivered' question — prefer this over getOrder when the question is specifically about delivery/tracking status.",
    input_schema: {
      type: "object" as const,
      properties: { awb: { type: "string", description: "AWB / tracking number" } },
      required: ["awb"],
    },
  },
  {
    name: "getRemittanceStatus",
    description:
      "Check COD remittance status for one order. IMPORTANT: Shipmozo's remittance API only exposes bank-transfer BATCH aggregates (date, order count, total amount, paid/pending) with no per-order breakdown, so this usually cannot confirm one specific order's individual remittance status — it will say so explicitly if that's the case. Relay that limitation honestly rather than guessing.",
    input_schema: {
      type: "object" as const,
      properties: { query: { type: "string", description: "Order name, Shipmozo order_id, or AWB number" } },
      required: ["query"],
    },
  },
  {
    name: "searchOrders",
    description:
      "Search/list multiple orders by shipment status (e.g. rto, delivered, in_transit, undelivered), customer name, phone, or order-date range. Returns up to 25 matching rows plus a total count. Use for 'show me all X' / 'how many X' questions.",
    input_schema: {
      type: "object" as const,
      properties: {
        status: { type: "string", description: "Shipment status filter, e.g. rto, delivered, in_transit, undelivered, cancelled" },
        customer: { type: "string", description: "Customer name, partial match" },
        phone: { type: "string", description: "Customer phone, partial match" },
        dateFrom: { type: "string", description: "YYYY-MM-DD, inclusive" },
        dateTo: { type: "string", description: "YYYY-MM-DD, inclusive" },
      },
    },
  },
  {
    name: "getOrderTimeline",
    description:
      "Get the full scan/tracking event history for an AWB — every courier checkpoint with date and location. Use for 'where has this parcel been' / tracking-history questions.",
    input_schema: {
      type: "object" as const,
      properties: { awb: { type: "string", description: "AWB / tracking number" } },
      required: ["awb"],
    },
  },
];

function stripHash(s: string): string {
  return orderNumberOf(s);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function findShipment(db: any, brand: StoreId, query: string) {
  const q = query.trim();
  const qNoHash = stripHash(q);
  return db.shipment.findFirst({
    where: {
      brand,
      provider: "shipmozo",
      OR: [
        { orderId: q },
        { awbNumber: q },
        { shopifyOrderName: q },
        { shopifyOrderName: { in: orderNameCandidates(qNoHash) } },
        { referenceId: q },
      ],
    },
  });
}

export async function toolGetOrder(query: string, brand: StoreId) {
  const db = getDb(brand);
  const shipment = await findShipment(db, brand, query);
  if (!shipment) return { found: false, searchedFor: query };

  const order = shipment.shopifyOrderName
    ? await db.order.findFirst({ where: { brand, name: shipment.shopifyOrderName } })
    : null;

  return {
    found: true,
    shopifyOrderName: shipment.shopifyOrderName,
    customerName: order?.customerName ?? null,
    amount: order?.totalPrice ?? null,
    financialStatus: order?.financialStatus ?? null,
    fulfillmentStatus: order?.fulfillmentStatus ?? null,
    shipmozoOrderId: shipment.orderId,
    shipmozoReferenceId: shipment.referenceId,
    awb: shipment.awbNumber,
    courier: shipment.courier,
    paymentType: shipment.paymentType,
    codAmount: shipment.codAmount,
    status: shipment.status,
    rtoDelivered: shipment.rtoDelivered,
    orderDate: shipment.orderDate,
    expectedDelivery: shipment.expectedDelivery,
    statusUpdatedAt: shipment.statusUpdatedAt,
    lastSynced: shipment.lastSynced,
  };
}

export async function toolGetLiveShipmentStatus(awb: string, brand: StoreId) {
  const db = getDb(brand);
  const shipment = await db.shipment.findFirst({ where: { brand, provider: "shipmozo", awbNumber: awb } });
  const dbPart = shipment
    ? {
        db_status: shipment.status,
        db_courier: shipment.courier,
        db_expected_delivery: shipment.expectedDelivery,
        db_synced_at: shipment.lastSynced,
      }
    : null;

  let livePart: Record<string, unknown> | null = null;
  let liveError: string | null = null;
  try {
    const resp = await smGet<TrackData>(`/track-order?awb_number=${encodeURIComponent(awb)}`, brand);
    if (smOk(resp as SmResponse)) {
      const d = resp.data;
      livePart = {
        live_status: d?.current_status ?? null,
        live_courier: d?.courier ?? null,
        live_expected_delivery_date: d?.expected_delivery_date ?? null,
        live_status_time: d?.status_time ?? null,
      };
    } else {
      liveError = (resp as SmResponse)?.message ?? "Shipmozo tracking call did not return ok";
    }
  } catch (err) {
    liveError = err instanceof Error ? err.message : "Shipmozo tracking call failed";
  }

  if (!dbPart && !livePart) return { found: false, searchedFor: awb };
  return { found: true, awb, db: dbPart, live: livePart, liveError };
}

export async function toolGetRemittanceStatus(query: string, brand: StoreId) {
  const orderInfo = await toolGetOrder(query, brand);
  if (!orderInfo.found) return { found: false, reason: "Order not found" };
  if (orderInfo.paymentType !== "COD") {
    return {
      found: true,
      orderFound: true,
      isCod: false,
      note: "This order is not COD — no courier remittance applies (prepaid orders settle at the payment gateway, not via a courier COD batch).",
    };
  }
  return {
    found: true,
    orderFound: true,
    isCod: true,
    codAmount: orderInfo.codAmount,
    perOrderRemittanceAvailable: false,
    reason:
      "Shipmozo's remittance API only exposes bank-transfer BATCH aggregates (date, order count, total amount, paid/pending) — it does not list which specific orders are inside a batch. Cannot confirm this individual order's remittance status from available data.",
  };
}

export async function toolSearchOrders(args: { status?: string; customer?: string; phone?: string; dateFrom?: string; dateTo?: string }, brand: StoreId) {
  const db = getDb(brand);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const where: any = { brand, provider: "shipmozo" };
  if (args.status) where.status = args.status.toLowerCase();
  if (args.dateFrom || args.dateTo) {
    where.orderDate = {};
    if (args.dateFrom) where.orderDate.gte = new Date(args.dateFrom);
    if (args.dateTo) where.orderDate.lte = new Date(`${args.dateTo}T23:59:59`);
  }
  let shipments = await db.shipment.findMany({ where, orderBy: { orderDate: "desc" }, take: 500 });

  if (args.customer || args.phone) {
    const names = shipments.map((s: { shopifyOrderName: string | null }) => s.shopifyOrderName).filter(Boolean) as string[];
    const orders = names.length ? await db.order.findMany({ where: { brand, name: { in: names } } }) : [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const byName: Record<string, any> = Object.fromEntries(orders.map((o: { name: string }) => [o.name, o]));
    shipments = shipments.filter((s: { shopifyOrderName: string | null }) => {
      const o = s.shopifyOrderName ? byName[s.shopifyOrderName] : null;
      if (args.customer && !o?.customerName?.toLowerCase().includes(args.customer.toLowerCase())) return false;
      if (args.phone && !o?.phone?.includes(args.phone)) return false;
      return true;
    });
  }

  const total = shipments.length;
  const capped = shipments.slice(0, 25);
  return {
    found: total > 0,
    total,
    returned: capped.length,
    truncated: total > 25,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    orders: capped.map((s: any) => ({
      shopifyOrderName: s.shopifyOrderName,
      awb: s.awbNumber,
      status: s.status,
      courier: s.courier,
      paymentType: s.paymentType,
      orderDate: s.orderDate,
      statusUpdatedAt: s.statusUpdatedAt,
    })),
  };
}

export async function toolGetOrderTimeline(awb: string, brand: StoreId) {
  try {
    const resp = await smGet<TrackData>(`/track-order?awb_number=${encodeURIComponent(awb)}`, brand);
    if (!smOk(resp as SmResponse)) return { found: false, error: (resp as SmResponse)?.message ?? "track-order failed" };
    const scans = resp.data?.scan_detail ?? [];
    return {
      found: scans.length > 0,
      awb,
      events: scans.map((s) => ({ date: s.date ?? null, status: s.status ?? null, location: s.location ?? null })),
    };
  } catch (err) {
    return { found: false, error: err instanceof Error ? err.message : "track-order failed" };
  }
}

export async function executeTool(name: string, input: Record<string, unknown>, brand: StoreId): Promise<unknown> {
  switch (name) {
    case "getOrder":
      return toolGetOrder(String(input.query ?? ""), brand);
    case "getLiveShipmentStatus":
      return toolGetLiveShipmentStatus(String(input.awb ?? ""), brand);
    case "getRemittanceStatus":
      return toolGetRemittanceStatus(String(input.query ?? ""), brand);
    case "searchOrders":
      return toolSearchOrders(input as { status?: string; customer?: string; phone?: string; dateFrom?: string; dateTo?: string }, brand);
    case "getOrderTimeline":
      return toolGetOrderTimeline(String(input.awb ?? ""), brand);
    default:
      return { error: `Unknown tool: ${name}` };
  }
}
