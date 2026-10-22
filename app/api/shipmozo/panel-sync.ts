import { getDb } from "@/lib/db";
import { WEBPAREX_BASE, getWebparexToken, webparexFetch, webparexFetchWithRetry, toISTDateOnly, WEBPAREX_PRIORITY, type PanelBrand } from "./webparex-client";

// Shared by the "Sync Shimozo" / "Sync Shopify" buttons (shipments/sync,
// shipments/sync-shopify) and the unattended job in lib/shipmozoAutoSync.ts.
// Moved here from shipments/sync/route.ts on 2026-10-22, logic unchanged.

// Bulk status sync — replaces the old per-AWB v1 track-order loop (~1000+
// sequential shipping-api.com calls, ~5-7min, no rate-limit handling, no
// terminal skip). /customer/orders (webparex panel API, same host/token as
// NDR) returns EVERY order — including cancelled and pre-AWB ones, matched
// by ref_order_id (Shopify order name) — paginated ~100/page. A full store
// history fits in ~10 pages / ~5s (measured live 2026-08-17, 971 orders).
//
// Known gaps vs the old per-AWB track-order call (neither is needed for
// status refresh, so left alone rather than adding calls back):
//  - no expected_delivery_date field — Shipment.expectedDelivery is left
//    untouched by this sync (still set at import time by sync-zyvor.mjs's
//    importNewShipments).
//  - no total_shipping_charges field — Shipment.shippingCost likewise left
//    untouched here.
const WEBPAREX_ORDERS_ENDPOINT = "/customer/orders";
const MAX_PAGES = 30; // safety cap — ~1090 shipments / ~100 per page is ~11 pages today

interface WebparexBuyerDetail { name?: string; pincode?: string; city?: string; state?: string }
interface WebparexSyncRow {
  id?: number; // webparex's internal numeric id (e.g. 17892384) — distinct from order_id/ref_order_id, needed by the label + cancel endpoints
  order_id?: string;
  ref_order_id?: string;
  awb_number?: string;
  courier?: string;
  lr_number?: string;
  payment_type?: string;
  order_status?: string; // "SCHEDULED" | "CANCELLED" — cancellation lives here, NOT in webparex_status
  webparex_status?: string; // PICKUP_PENDING | PICKUP_COMPLETED | IN_TRANSIT | OUT_FOR_DELIVERY | DELIVERED | UNDELIVERED | RTO | RTO_DELIVERED
  is_rto?: string; // "YES" | "NO"
  buyer_detail?: WebparexBuyerDetail;
  order_tags?: string[]; // e.g. ["fastrr","low","SR_STANDARD","Standard","rto_prediction_high"] — confirmed present on every status, not just NDR-filtered rows (captured 2026-08-18)
  // Amount to collect from the customer — named differently than the v1
  // API's `collectable_amount` (see order-detail/[orderId]/route.ts and
  // sync-zyvor.mjs's importNewShipments), same semantic value,
  // payment_type-gated: cod_amount for COD, order_amount for prepaid. This
  // bulk panel endpoint was never mapping either field into Shipment.codAmount
  // — fixed 2026-09-16 (see CLAUDE.md Gotchas) after a live order (#3160)
  // got quoted a wrong hallucinated price by the voice agent because this
  // was the path that enriched it (v1 API couldn't resolve it yet) and left
  // codAmount null.
  cod_amount?: string | number;
  order_amount?: string | number;
}
interface WebparexOrdersResponse {
  result?: string;
  status?: string;
  total?: number;
  total_pages?: number;
  next_page_url?: string | null;
  data?: WebparexSyncRow[];
}

// webparex_status → our internal status vocabulary (see STATUS_MAP in the
// shipping page). Cancellation is checked separately via order_status first
// — a cancelled-before-pickup order still carries a stale webparex_status
// like PICKUP_PENDING (confirmed live 2026-08-17).
const WEBPAREX_STATUS_MAP: Record<string, string> = {
  PICKUP_PENDING: "pickup_scheduled",
  PICKUP_COMPLETED: "picked_up",
  IN_TRANSIT: "in_transit",
  OUT_FOR_DELIVERY: "out_for_delivery",
  DELIVERED: "delivered",
  UNDELIVERED: "undelivered",
  RTO: "rto",
  RTO_DELIVERED: "rto",
};

// webparex_status stays a generic PICKUP_COMPLETED/IN_TRANSIT/OUT_FOR_DELIVERY
// even once a shipment is already on its RTO (return) leg — is_rto is the
// real "which direction is this parcel moving" flag, independent of that
// generic label. Same class of bug as sync-zyvor.mjs's rto_awb_number check
// (found 2026-08-17: "71 shipments silently missing from RTO Deductions
// because normalizeStatus(current_status) alone missed this") — this bulk
// webparex path never got the equivalent fix, so every "Sync Statuses" click
// was re-inflating in_transit/out_for_delivery/picked_up with shipments that
// are actually mid-RTO (confirmed live 2026-08-27: 64 of 253 "in_transit"
// rows were is_rto=YES). Must be checked before the generic map, not after.
const RTO_IN_PROGRESS_WEBPAREX_STATUSES = new Set(["PICKUP_COMPLETED", "IN_TRANSIT", "OUT_FOR_DELIVERY"]);

function statusFromRow(row: WebparexSyncRow, fallback: string): string {
  if (row.order_status === "CANCELLED") return "cancelled";
  // AWB is generated at booking/pickup-scheduling time — webparex_status
  // stays PICKUP_PENDING for a not-yet-booked order too (order_status is
  // literally "NEW_ORDER" for these, confirmed live 2026-08-17, e.g. #2088),
  // so PICKUP_PENDING alone doesn't mean "scheduled". No AWB → not booked yet.
  if (row.webparex_status === "PICKUP_PENDING" && !row.awb_number) return "new_order";
  if (row.is_rto === "YES" && RTO_IN_PROGRESS_WEBPAREX_STATUSES.has(row.webparex_status ?? "")) return "rto";
  return WEBPAREX_STATUS_MAP[row.webparex_status ?? ""] ?? fallback;
}

// Same payment_type-gated field selection scripts/backfill-zyvor-cod-amount.mjs
// used one-time — cod_amount for COD orders, order_amount for prepaid (0).
// Returns null (leave existing value alone) rather than 0 when the row has
// neither field, so a transient missing field on one sync pass can't
// overwrite a previously-good amount with a wrong zero.
function codAmountFromRow(row: WebparexSyncRow): number | null {
  const raw = row.payment_type?.toUpperCase() === "COD" ? row.cod_amount : row.order_amount;
  return raw != null ? Number(raw) : null;
}

async function fetchAllOrders(token: string, dateFrom: string, dateTo: string): Promise<{ rows: WebparexSyncRow[]; pages: number }> {
  const rows: WebparexSyncRow[] = [];
  let page = 1, totalPages = 1;
  while (page <= MAX_PAGES) {
    const params = new URLSearchParams({ type: "DOM", date: `${dateFrom} to ${dateTo}`, page: String(page), order_by: "created_at", from: "WEB", no_warehouse: "false" });
    const resp = await webparexFetchWithRetry<WebparexOrdersResponse>(`${WEBPAREX_BASE}${WEBPAREX_ORDERS_ENDPOINT}?${params.toString()}`, { method: "GET" }, token, { priority: WEBPAREX_PRIORITY.HIGH });
    totalPages = resp.total_pages ?? 1;
    rows.push(...(resp.data ?? []));
    const hasNext = Boolean(resp.next_page_url) && page < totalPages;
    if (!hasNext) break;
    page++;
  }
  return { rows, pages: Math.min(page, totalPages) };
}

export class PanelSyncError extends Error {
  constructor(public code: "not_configured" | "webparex_fetch_failed" | "channel_sync_failed", message: string) { super(message); }
}

export interface PanelSyncResult {
  synced: number; skippedTerminal: number; notFound: number; failed: number;
  total: number; apiCalls: number; elapsedMs: number; dateFrom: string; dateTo: string;
}

// Pulls order rows from the panel and updates every local Shipment row of
// the brand that matches one (by orderId, else by Shopify order name, which
// is what fills the blank rows Stage 3 of scripts/sync-zyvor.mjs creates).
// `sinceDays` narrows the panel date range (and so the rows checked); the
// button leaves it unset and covers every order since the oldest shipment.
export async function syncShipmentsFromPanel(brand: PanelBrand, opts: { sinceDays?: number } = {}): Promise<PanelSyncResult> {
  const t0 = Date.now();
  const db = getDb(brand);

  let token: string;
  try {
    token = await getWebparexToken({ brand });
  } catch (e) {
    throw new PanelSyncError("not_configured", e instanceof Error ? e.message : String(e));
  }

  const since = opts.sinceDays != null ? new Date(Date.now() - opts.sinceDays * 86400_000) : null;
  const [shipments, earliest] = await Promise.all([
    db.shipment.findMany({ where: { provider: "shipmozo", brand, ...(since ? { orderDate: { gte: since } } : {}) } }),
    db.shipment.aggregate({ where: { provider: "shipmozo", brand }, _min: { orderDate: true } }),
  ]);

  const dateFrom = since
    ? toISTDateOnly(new Date(since.getTime() - 86400_000))
    : earliest._min.orderDate ? toISTDateOnly(new Date(earliest._min.orderDate.getTime() - 86400_000)) : "2025-01-01";
  const dateTo = toISTDateOnly(new Date());

  let bulk: { rows: WebparexSyncRow[]; pages: number };
  try {
    bulk = await fetchAllOrders(token, dateFrom, dateTo);
  } catch (e) {
    throw new PanelSyncError("webparex_fetch_failed", e instanceof Error ? e.message : String(e));
  }

  const byOrderId = new Map<string, WebparexSyncRow>();
  const byRefOrderId = new Map<string, WebparexSyncRow>();
  for (const row of bulk.rows) {
    if (row.order_id) byOrderId.set(row.order_id, row);
    if (row.ref_order_id) {
      // A rebooking after cancellation (see below) means the SAME
      // ref_order_id can appear on two different webparex rows (old
      // cancelled one + new live one) — never let a live row get shadowed
      // by a cancelled one just because it happened to load first/last.
      const existing = byRefOrderId.get(row.ref_order_id);
      if (!existing || (existing.order_status === "CANCELLED" && row.order_status !== "CANCELLED")) {
        byRefOrderId.set(row.ref_order_id, row);
      }
    }
  }

  let synced = 0, skippedTerminal = 0, notFound = 0, failed = 0;

  for (const s of shipments) {
    let row: WebparexSyncRow | undefined =
      (s.orderId ? byOrderId.get(s.orderId) : undefined) ?? (s.shopifyOrderName ? byRefOrderId.get(s.shopifyOrderName) : undefined);

    // Rebooking guard (found live 2026-08-21, order #2115): a cancelled order
    // can get manually rebooked in the panel under a BRAND-NEW order_id/
    // internal id (same ref_order_id/Shopify order). The lookup above keys
    // off our STORED (stale) orderId first, so it kept matching the old
    // cancelled webparex row and never noticed the new one — confirmed
    // live: #2115's shipment sat frozen at status=cancelled/old internalId
    // while webparex's own pickup-pending list already showed a fresh
    // id+AWB for the same ref_order_id. When the orderId match is cancelled,
    // check for a different, non-cancelled row sharing the same
    // ref_order_id and prefer that live one instead.
    if (row?.order_status === "CANCELLED" && s.shopifyOrderName) {
      const refMatch = byRefOrderId.get(s.shopifyOrderName);
      if (refMatch && refMatch.id !== row.id && refMatch.order_status !== "CANCELLED") row = refMatch;
    }

    // The terminal-skip below must not swallow a genuine rebooking, or the
    // rebooked shipment silently never re-enters our synced status/
    // Action-table again.
    const rebooked = Boolean(row?.id && s.shimozoInternalId && row.id !== s.shimozoInternalId);

    // Adjustment A: skip only delivered + cancelled (and not rebooked) — RTO
    // keeps syncing since in-transit-RTO → RTO-delivered still changes and
    // the passbook RTO P&L depends on current RTO state.
    if ((s.status === "delivered" || s.status === "cancelled") && !rebooked) {
      skippedTerminal++;
      // order_tags are static-ish (priority band, rto-prediction, courier
      // partner) — cheap to backfill even on a terminal row since the bulk
      // fetch above already has it in memory (no extra API call). Only write
      // once per row (orderTags null) so repeat runs don't re-write unchanged
      // terminal rows every time.
      const terminalCodAmount = row ? codAmountFromRow(row) : null;
      if ((row?.order_tags && s.orderTags == null) || (row?.id && s.shimozoInternalId == null) || (row?.buyer_detail?.pincode && s.consigneePinCode == null) || (terminalCodAmount != null && s.codAmount == null)) {
        try {
          await db.shipment.update({
            where: { id: s.id },
            data: {
              orderTags: row?.order_tags && s.orderTags == null ? JSON.stringify(row.order_tags) : undefined,
              shimozoInternalId: row?.id && s.shimozoInternalId == null ? row.id : undefined,
              consigneePinCode: row?.buyer_detail?.pincode && s.consigneePinCode == null ? row.buyer_detail.pincode : undefined,
              consigneeCity: row?.buyer_detail?.city && s.consigneeCity == null ? row.buyer_detail.city : undefined,
              consigneeState: row?.buyer_detail?.state && s.consigneeState == null ? row.buyer_detail.state : undefined,
              codAmount: terminalCodAmount != null && s.codAmount == null ? terminalCodAmount : undefined,
            },
          });
        } catch { /* non-fatal, next run retries */ }
      }
      continue;
    }

    if (!row) { notFound++; continue; }

    try {
      const status = statusFromRow(row, s.status);
      const rtoDelivered = row.webparex_status === "RTO_DELIVERED";
      const codAmount = codAmountFromRow(row);
      await db.shipment.update({
        where: { id: s.id },
        data: {
          orderId: row.order_id ?? s.orderId,
          status,
          rtoDelivered,
          awbNumber: row.awb_number || s.awbNumber,
          courier: row.courier || s.courier,
          lrNumber: row.lr_number || s.lrNumber,
          paymentType: row.payment_type ? row.payment_type.toUpperCase() : s.paymentType,
          codAmount: codAmount ?? s.codAmount,
          orderTags: row.order_tags ? JSON.stringify(row.order_tags) : s.orderTags,
          shimozoInternalId: row.id ?? s.shimozoInternalId,
          consigneePinCode: row.buyer_detail?.pincode || s.consigneePinCode,
          consigneeCity: row.buyer_detail?.city || s.consigneeCity,
          consigneeState: row.buyer_detail?.state || s.consigneeState,
          lastSynced: new Date(),
          statusUpdatedAt: status !== s.status ? new Date() : s.statusUpdatedAt,
        },
      });
      synced++;
    } catch {
      failed++;
    }
  }

  return {
    synced, skippedTerminal, notFound, failed,
    total: shipments.length,
    apiCalls: bulk.pages,
    elapsedMs: Date.now() - t0,
    dateFrom, dateTo,
  };
}

// "Sync Shopify" button — triggers Shimozo's own channel-sync, which pulls
// new orders from the connected Shopify store INTO Shimozo (the manual-panel
// step this automates: panel.shipmozo.com → Orders → Sync). Captured live
// from the panel's own webpack bundle: GET /customer/channel/sync?from=WEB&_t=<ms>,
// same host/auth/headers as every other webparex call. This does NOT import
// anything into our own DB — new Shopify orders land as local Shipment rows
// automatically via scripts/sync-zyvor.mjs's 5-min cron (importNewShipments).
const WEBPAREX_CHANNEL_SYNC_ENDPOINT = "/customer/channel/sync";

interface WebparexChannelSyncResponse {
  result?: string;
  status?: string;
  message?: string;
  // Confirmed live 2026-09-03: {"result":"1","message":"Order Synchronization
  // Started","data":[]} — this kicks off an async job on Shimozo's side, it
  // does NOT return a synced-order count or list. `synced_count` is a
  // defensive fallback in case Shimozo's response shape ever adds one; `data`
  // is deliberately NOT used as a count source since it's always [] today.
  synced_count?: number;
  data?: unknown;
}

// Starts the panel's Shopify → Shipmozo order sync. Returns the panel's
// message; throws PanelSyncError when the panel refuses or is unreachable.
export async function triggerChannelSync(brand: PanelBrand): Promise<{ message: string; count: number | null }> {
  let token: string;
  try {
    token = await getWebparexToken({ brand });
  } catch (e) {
    throw new PanelSyncError("not_configured", e instanceof Error ? e.message : String(e));
  }
  const params = new URLSearchParams({ from: "WEB", _t: String(Date.now()) });
  let resp: WebparexChannelSyncResponse;
  try {
    resp = await webparexFetch<WebparexChannelSyncResponse>(
      `${WEBPAREX_BASE}${WEBPAREX_CHANNEL_SYNC_ENDPOINT}?${params.toString()}`,
      { method: "GET" },
      token,
      { priority: WEBPAREX_PRIORITY.HIGH }
    );
  } catch (e) {
    throw new PanelSyncError("webparex_fetch_failed", e instanceof Error ? e.message : String(e));
  }
  if (resp.result === "0" || (resp.status && resp.status !== "SUCCESS" && resp.status !== "1")) {
    throw new PanelSyncError("channel_sync_failed", resp.message ?? "Shimozo channel sync failed");
  }
  return { message: resp.message ?? "Shopify orders synced to Shimozo", count: resp.synced_count ?? null };
}
