// NDR (Non-Delivery Report) adapter — rebuilt twice, then extended once, all
// on 2026-08-15. History (don't redo any of this):
// 1. Shipmozo's documented v1 API has no NDR endpoint — an earlier version
//    derived NDR by looping track-order and loosely matching "undelivered",
//    which massively over-counted (306 vs the real 22-23).
// 2. Replaced with the real webparex.in panel endpoint the Shipmozo panel UI
//    itself calls for the order list — correct multi-condition filter,
//    server-side, exact count match.
// 3. Shipmozo removed the direct "reattempt" button from their panel — the
//    working path is raising a support ticket under the "Reattempt shipment"
//    category (customer_support_category_id=6, confirmed live). Local-only
//    queuing is gone for REATTEMPT; RTO still has no confirmed ticket
//    category, so it stays local-only (see markRto path below).
import type { StoreId } from "../../../lib/stores";
import { getDb } from "../../../lib/db";
import { WEBPAREX_BASE, getWebparexToken, webparexFetch, defaultDateRange, WEBPAREX_PRIORITY } from "./webparex-client";

const WEBPAREX_ORDERS_ENDPOINT = "/customer/orders";
const WEBPAREX_TICKET_CREATE_ENDPOINT = "/customer/ticket/create";
const WEBPAREX_TICKET_LIST_ENDPOINT = "/customer/ticket";
const WEBPAREX_TICKET_DETAILS_ENDPOINT = "/customer/ticket/details";
const WEBPAREX_TICKET_UPDATE_ENDPOINT = "/customer/ticket/update";
const WEBPAREX_TRACK_ENDPOINT = "/customer/track-order";

// This exact filter combination — forward domestic shipments, scheduled,
// webparex_status UNDELIVERED, not already RTO — IS the panel's definition of
// "true NDR order". Fixed, not configurable; only date range varies per call.
const NDR_FIXED_PARAMS = {
  type: "DOM",
  order_status: "SCHEDULED",
  webparex_status: "UNDELIVERED",
  is_RTO: "NO",
  order_by: "NDR_at",
  order_process: "FORWARD",
  no_warehouse: "false",
  from: "WEB",
};

// "Reattempt shipment" ticket category — confirmed live 2026-08-15 (create +
// list both agree). Shipmozo's panel dropdown also has "Return shipment" for
// RTO but its category_id hasn't been captured — don't guess it; markRto
// stays local-only until that's confirmed (see comment on that function).
const REATTEMPT_CATEGORY_ID = 6;

// Very small in-memory caches so switching tabs / re-mounting quickly, or a
// bulk reattempt run's sequential per-order calls, don't re-hit the panel
// every time. Process-local, fine for this internal tool (PM2 keeps one
// long-lived process).
const listCache = new Map<string, { at: number; orders: NdrOrder[]; total: number }>();
const LIST_CACHE_TTL_MS = 5 * 60_000;
const openTicketsCache = new Map<StoreId, { at: number; byAwb: Map<string, WebparexTicketRow> }>();
const OPEN_TICKETS_CACHE_TTL_MS = 60_000;

export interface NdrOrder {
  id: string;
  order: string | null; // Shopify order name, e.g. "#1670"
  customer: string | null;
  shipmozoId: string | null;
  awb: string | null;
  courier: string | null;
  type: string | null; // payment_type
  status: string | null; // webparex_status, e.g. "UNDELIVERED"
  cost: number | null;
  estDelivery: string | null; // not present in this endpoint's response — always null for now
  synced: string | null;
  ticketId: string | null; // user_ticket_id, if the panel has one raised
  tags: string[]; // order_tags, e.g. ["rto_prediction_high"]
  // Local Order table join (by ref_order_id == Order.name), for the Customer
  // hover tooltip — same fields/pattern as /api/shipmozo/shipments.
  customerPhone: string | null;
  orderCreatedAt: string | null;
  lineItems: { title: string; quantity: number }[] | null;
  // Internal NDR-call log (NdrCall table) — team's own "did we call them"
  // outcome, separate from the courier tracking-derived refusal flag.
  ndrCallOutcome: string | null; // CALL_CONFIRMED | REFUSED_ON_CALL | null
  ndrCallAt: string | null;
  // Latest AI re-delivery call (NdrAiCall, lib/voiceAgent/ndrCalling.ts), if any.
  aiCall: NdrAiCallInfo | null;
}

export interface NdrAiCallInfo {
  status: string; // CALLING | DONE | FAILED
  outcome: string | null; // reattempt | refused | unclear | wrong_person | not_reachable
  attempts: number;
  lastCalledAt: string | null;
  summary: string | null;
  preferredDate: string | null;
  preferredTime: string | null;
  addressNote: string | null;
  alternatePhone: string | null;
  ticketAction: string | null;
  deliveryAddress: string | null;
  addressStatus: string | null; // confirmed | corrected (address-problem calls)
  correctedAddress: string | null;
}

interface WebparexBuyerDetail {
  name?: string;
}

interface WebparexOrderRow {
  order_id?: string;
  ref_order_id?: string;
  awb_number?: string;
  courier?: string;
  payment_type?: string;
  webparex_status?: string;
  order_amount?: string | number;
  cod_amount?: string | number;
  buyer_detail?: WebparexBuyerDetail;
  user_ticket_id?: string;
  order_tags?: string[];
}

interface WebparexOrdersResponse {
  result?: string;
  status?: string; // present on error responses, e.g. "INVALID_CREDENTIALS"
  message?: string;
  total?: number;
  total_pages?: number;
  current_page?: number;
  next_page_url?: string | null;
  data?: WebparexOrderRow[];
}

interface WebparexTicketRow {
  id: number;
  ticket_id: string; // e.g. "#RA916487"
  category: string;
  category_id: number;
  status: string; // "Open", etc.
  order_id: string;
  awb_number: string;
}

interface WebparexTicketListResponse {
  result?: string;
  status?: string;
  message?: string;
  total?: number;
  total_pages?: number;
  next_page_url?: string | null;
  data?: WebparexTicketRow[];
}

interface WebparexTicketCreateResponse {
  result?: string;
  status?: string;
  message?: string;
  data?: unknown[];
}

function normalizeRow(row: WebparexOrderRow): NdrOrder {
  const costRaw = row.payment_type === "COD" ? row.cod_amount : row.order_amount;
  return {
    id: row.order_id ?? row.awb_number ?? row.ref_order_id ?? crypto.randomUUID(),
    order: row.ref_order_id ?? null,
    customer: row.buyer_detail?.name ?? null,
    shipmozoId: row.order_id ?? null,
    awb: row.awb_number ?? null,
    courier: row.courier ?? null,
    type: row.payment_type ?? null,
    status: row.webparex_status ?? null,
    cost: costRaw != null && costRaw !== "" ? Number(costRaw) : null,
    estDelivery: null, // not returned by this endpoint
    synced: new Date().toISOString(),
    ticketId: row.user_ticket_id || null,
    tags: Array.isArray(row.order_tags) ? row.order_tags : [],
    customerPhone: null,
    orderCreatedAt: null,
    lineItems: null,
    ndrCallOutcome: null,
    ndrCallAt: null,
    aiCall: null,
  };
}

// Order.lineItems is a JSON snapshot (title/quantity) — same shape/parse as
// /api/shipmozo/shipments/route.ts's parseLineItems.
function parseLineItems(raw: string): { title: string; quantity: number }[] | null {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return arr.map((li) => ({ title: String(li.title ?? "Item"), quantity: Number(li.quantity ?? 1) }));
  } catch {
    return null;
  }
}

// Joins the local Order table (by name == ref_order_id) onto NDR rows so the
// Customer hover tooltip can show product/qty, order date, and phone without
// a separate per-row fetch — batched, matches the shipments route's pattern.
async function joinLocalOrderData(store: StoreId, orders: NdrOrder[]): Promise<void> {
  const names = [...new Set(orders.map((o) => o.order).filter((n): n is string => Boolean(n)))];
  if (names.length === 0) return;
  const db = getDb(store);
  const rows = await db.order.findMany({ where: { name: { in: names } }, select: { name: true, phone: true, createdAt: true, lineItems: true } });
  const byName = new Map(rows.map((r) => [r.name, r]));
  for (const o of orders) {
    const match = o.order ? byName.get(o.order) : undefined;
    if (!match) continue;
    o.customerPhone = match.phone ?? null;
    o.orderCreatedAt = match.createdAt ? match.createdAt.toISOString() : null;
    o.lineItems = parseLineItems(match.lineItems);
  }
}

// Joins our own internal NdrCall log (team's logged call outcome) onto NDR
// rows — batched, same pattern as joinLocalOrderData. Purely internal state,
// never sent to Shipmozo/webparex.
async function joinNdrCallOutcomes(store: StoreId, orders: NdrOrder[]): Promise<void> {
  const names = [...new Set(orders.map((o) => o.order).filter((n): n is string => Boolean(n)))];
  if (names.length === 0) return;
  const db = getDb(store);
  const [rows, aiRows] = await Promise.all([
    db.ndrCall.findMany({ where: { brand: store, orderName: { in: names } } }),
    db.ndrAiCall.findMany({ where: { brand: store, orderName: { in: names } } }),
  ]);
  const byName = new Map(rows.map((r) => [r.orderName, r]));
  const aiByName = new Map(aiRows.map((r) => [r.orderName, r]));
  for (const o of orders) {
    const match = o.order ? byName.get(o.order) : undefined;
    if (match) {
      o.ndrCallOutcome = match.outcome;
      o.ndrCallAt = match.calledAt.toISOString();
    }
    const ai = o.order ? aiByName.get(o.order) : undefined;
    o.aiCall = ai
      ? {
          status: ai.status, outcome: ai.outcome, attempts: ai.attempts,
          lastCalledAt: ai.lastCalledAt ? ai.lastCalledAt.toISOString() : null,
          summary: ai.summary, preferredDate: ai.preferredDate, preferredTime: ai.preferredTime,
          addressNote: ai.addressNote, alternatePhone: ai.alternatePhone, ticketAction: ai.ticketAction,
          deliveryAddress: ai.deliveryAddress, addressStatus: ai.addressStatus, correctedAddress: ai.correctedAddress,
        }
      : null;
  }
}

export async function setNdrCallOutcome({ store, orderName, outcome }: { store: StoreId; orderName: string; outcome: "CALL_CONFIRMED" | "REFUSED_ON_CALL" | "NOT_REACHABLE" }): Promise<{ calledAt: string }> {
  const db = getDb(store);
  const row = await db.ndrCall.upsert({
    where: { brand_orderName: { brand: store, orderName } },
    create: { brand: store, orderName, outcome },
    update: { outcome, calledAt: new Date() },
  });
  return { calledAt: row.calledAt.toISOString() };
}

export interface NdrListResult {
  ok: boolean;
  orders: NdrOrder[];
  total: number; // real total from the panel's own count, not just orders.length
  checked: number;
  failed: number;
  error?: string;
  stage?: "webparex-list";
}

export async function listNdrOrders({
  store,
  force,
  dateFrom,
  dateTo,
}: {
  store: StoreId;
  force?: boolean;
  dateFrom?: string;
  dateTo?: string;
}): Promise<NdrListResult> {
  const defaults = defaultDateRange();
  const resolvedDateFrom = dateFrom ?? defaults.dateFrom;
  const resolvedDateTo = dateTo ?? defaults.dateTo;
  const cacheKey = `${store}:${resolvedDateFrom}:${resolvedDateTo}`;

  const cached = listCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < LIST_CACHE_TTL_MS) {
    // NdrCall outcomes are local, mutate independently of the panel data —
    // re-join fresh every call even on a cache hit, so a just-logged call
    // outcome shows up without waiting out the 5-min panel-data cache.
    await joinNdrCallOutcomes(store, cached.orders);
    return { ok: true, orders: cached.orders, total: cached.total, checked: cached.total, failed: 0 };
  }

  try {
    console.log(`[shipmozo ndr] stage=webparex-list brand=${store} range=${resolvedDateFrom}..${resolvedDateTo}`);
    const token = await getWebparexToken();
    const orders: NdrOrder[] = [];
    let total = 0;
    let page = 1;
    // Safety cap — 22 rows / 50 per page is 1 page today; this just prevents
    // a runaway loop if the panel's pagination fields ever misbehave.
    const MAX_PAGES = 50;
    while (page <= MAX_PAGES) {
      const params = new URLSearchParams({ ...NDR_FIXED_PARAMS, date: `${resolvedDateFrom} to ${resolvedDateTo}`, page: String(page) });
      const resp = await webparexFetch<WebparexOrdersResponse>(`${WEBPAREX_BASE}${WEBPAREX_ORDERS_ENDPOINT}?${params.toString()}`, { method: "GET" }, token);
      total = resp.total ?? total;
      const rows = resp.data ?? [];
      for (const row of rows) orders.push(normalizeRow(row));
      const totalPages = resp.total_pages ?? 1;
      const hasNext = Boolean(resp.next_page_url) && page < totalPages;
      console.log(`[shipmozo ndr] webparex page ${page}/${totalPages} — ${rows.length} rows (total=${total})`);
      if (!hasNext) break;
      page++;
    }

    await joinLocalOrderData(store, orders);
    await joinNdrCallOutcomes(store, orders);
    listCache.set(cacheKey, { at: Date.now(), orders, total });
    console.log(`[shipmozo ndr] done brand=${store} total=${total} fetched=${orders.length}`);
    return { ok: true, orders, total, checked: total, failed: 0 };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[shipmozo ndr] fatal at stage=webparex-list brand=${store}:`, message);
    return { ok: false, orders: [], total: 0, checked: 0, failed: 0, error: message, stage: "webparex-list" };
  }
}

// Fetches every OPEN "Reattempt shipment" ticket in the date range, keyed by
// AWB, for duplicate-prevention. Fetched once per bulk run (cached 60s) —
// NOT called per-order, per the explicit "fetch once" requirement.
async function fetchOpenReattemptTickets(dateFrom: string, dateTo: string): Promise<Map<string, WebparexTicketRow>> {
  const token = await getWebparexToken();
  const byAwb = new Map<string, WebparexTicketRow>();
  let page = 1;
  const MAX_PAGES = 20;
  while (page <= MAX_PAGES) {
    const params = new URLSearchParams({ status: "open", page: String(page), date: `${dateFrom} to ${dateTo}`, from: "WEB" });
    const resp = await webparexFetch<WebparexTicketListResponse>(`${WEBPAREX_BASE}${WEBPAREX_TICKET_LIST_ENDPOINT}?${params.toString()}`, { method: "GET" }, token);
    const rows = resp.data ?? [];
    for (const row of rows) {
      if (row.category_id === REATTEMPT_CATEGORY_ID && row.awb_number) byAwb.set(row.awb_number, row);
    }
    const totalPages = resp.total_pages ?? 1;
    if (!resp.next_page_url || page >= totalPages) break;
    page++;
  }
  return byAwb;
}

async function getOpenReattemptTicketsCached(store: StoreId): Promise<Map<string, WebparexTicketRow>> {
  const cached = openTicketsCache.get(store);
  if (cached && Date.now() - cached.at < OPEN_TICKETS_CACHE_TTL_MS) return cached.byAwb;
  const { dateFrom, dateTo } = defaultDateRange();
  const byAwb = await fetchOpenReattemptTickets(dateFrom, dateTo);
  openTicketsCache.set(store, { at: Date.now(), byAwb });
  return byAwb;
}

async function createReattemptTicket(awb: string, comment: string): Promise<{ ok: boolean; message: string }> {
  const token = await getWebparexToken();
  const form = new FormData();
  form.append("platform", "WEB");
  form.append("customer_support_category_id", String(REATTEMPT_CATEGORY_ID));
  form.append("order_id_or_awb_no", awb);
  form.append("comment", comment);
  // NOTE: do NOT set a Content-Type header manually — fetch derives the
  // multipart boundary from the FormData instance itself; a fixed header
  // here would produce a malformed body the endpoint rejects.
  const resp = await webparexFetch<WebparexTicketCreateResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_TICKET_CREATE_ENDPOINT}?from=WEB`,
    { method: "POST", body: form },
    token
  );
  console.log(`[shipmozo ndr] ticket-create awb=${awb} ->`, JSON.stringify(resp));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Ticket has raised successfully." : "ticket create failed") };
}

export interface RaiseReattemptResult {
  ok: boolean;
  alreadyOpen: boolean;
  ticketId?: string | null;
  error?: string;
}

// Real ticket creation — Shipmozo removed the direct reattempt action from
// their panel; raising a support ticket under "Reattempt shipment"
// (category_id 6) is the confirmed working path (live-verified 2026-08-15:
// create returns {result:"1","Ticket has raised successfully."}, and the
// created ticket shows up in the list endpoint with a real ticket_id).
export async function raiseReattemptTicket({
  store,
  awb,
  comment,
}: {
  store: StoreId;
  awb?: string | null;
  comment: string;
}): Promise<RaiseReattemptResult> {
  if (!awb) return { ok: false, alreadyOpen: false, error: "No AWB on this order — cannot raise a reattempt ticket without one" };
  try {
    const openTickets = await getOpenReattemptTicketsCached(store);
    const existing = openTickets.get(awb);
    if (existing) {
      return { ok: true, alreadyOpen: true, ticketId: existing.ticket_id };
    }

    const created = await createReattemptTicket(awb, comment);
    if (!created.ok) {
      // The panel's own duplicate check can catch something our cache missed
      // (e.g. a ticket raised through the actual panel UI moments ago) —
      // treat that as alreadyOpen, not a failure.
      if (/already raised/i.test(created.message)) {
        return { ok: true, alreadyOpen: true, ticketId: null };
      }
      return { ok: false, alreadyOpen: false, error: created.message };
    }

    // Optimistic local update so the rest of THIS bulk run's sequential
    // calls see the new ticket without a real re-fetch (create's response
    // doesn't return a ticket_id, so it's null here — filled in once the
    // 60s cache naturally refreshes).
    const cached = openTicketsCache.get(store);
    if (cached) {
      cached.byAwb.set(awb, { id: 0, ticket_id: "", category: "Reattempt shipment", category_id: REATTEMPT_CATEGORY_ID, status: "Open", order_id: "", awb_number: awb });
    }
    return { ok: true, alreadyOpen: false, ticketId: null };
  } catch (err) {
    return { ok: false, alreadyOpen: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// RTO has NO confirmed ticket category — the panel dropdown has a "Return
// shipment" option but its category_id hasn't been captured. Don't guess it
// (same rule as everywhere else in this file: verify against a live capture,
// never invent an id). Stays local-only until that's confirmed.
// TODO: capture the "Return shipment" category_id from DevTools the same way
// REATTEMPT_CATEGORY_ID=6 was captured, then give markRto the same treatment
// as raiseReattemptTicket above.
async function submitRtoToShipmozo(): Promise<{ ok: false; error: string }> {
  return { ok: false, error: "No confirmed RTO ticket category yet — queued locally, capture category_id from panel to wire this up" };
}

export async function queueNdrAction({
  store,
  orderId,
  awb,
  action,
  notes,
}: {
  store: StoreId;
  orderId: string;
  awb?: string;
  action: "REATTEMPT" | "RTO";
  notes?: string;
}): Promise<{ ok: boolean; alreadyOpen?: boolean; ticketId?: string | null; note: string }> {
  const db = getDb(store);

  if (action === "REATTEMPT") {
    const result = await raiseReattemptTicket({ store, awb, comment: notes || "Please arrange urgent delivery" });
    const status = result.ok ? (result.alreadyOpen ? "ALREADY_OPEN" : "TICKET_RAISED") : "FAILED";
    await db.ndrAction.create({
      data: {
        brand: store, orderId, awb: awb ?? null, action, addressNotes: notes ?? null,
        status, ticketId: result.ticketId ?? null, responseNote: result.error ?? null,
      },
    });
    return {
      ok: result.ok,
      alreadyOpen: result.alreadyOpen,
      ticketId: result.ticketId,
      note: result.ok
        ? (result.alreadyOpen ? "Ticket already open" : "Ticket raised")
        : (result.error ?? "Failed to raise ticket"),
    };
  }

  // RTO — still local-only (see submitRtoToShipmozo comment).
  const submit = await submitRtoToShipmozo();
  await db.ndrAction.create({
    data: { brand: store, orderId, awb: awb ?? null, action, addressNotes: notes ?? null, status: "QUEUED", responseNote: submit.error },
  });
  return { ok: true, note: submit.error };
}

/* ─────────────────────────── NDR Comments (live tracking) ─────────────────────────── */
// Confirmed live shape of GET /customer/track-order?awb_number=..&refresh=false&from=WEB
// (captured 2026-08-18): { result, message, data: [{ courier, awb_number, order_id,
// current_status, expected_delivery_date, brief_details: [{status,date,time}],
// scan: [{date,time,location,status,rider_contact}] }] }. `scan` is sorted newest-first.

interface WebparexTrackScan {
  date?: string;
  time?: string;
  location?: string;
  status?: string;
  // Not present in the live-captured payload (only `status` carries text
  // today) — kept optional for forward-compat in case the panel starts
  // sending a separate remark/comment per scan; the refusal matcher below
  // already checks these if they show up.
  remark?: string;
  comment?: string;
}

interface WebparexTrackBrief {
  status?: string;
  date?: string;
  time?: string;
}

interface WebparexTrackRow {
  awb_number?: string;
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

export interface NdrTrackingScan {
  date: string | null;
  time: string | null;
  location: string | null;
  status: string | null;
}

export interface NdrTracking {
  ok: boolean;
  awb: string;
  currentStatus: string | null;
  expectedDeliveryDate: string | null;
  attempted: boolean; // saw an out-for-delivery/undelivered/consignee-contact scan
  refused: boolean; // saw a courier-confirmed refusal/cancellation phrase — see REFUSAL_PHRASES
  refusalReason: string | null; // the matched phrase's friendly label, e.g. "Consignee refused to accept" — null if none matched (RTO tab shows "Check" in that case, same phrase list used by both NDR and RTO)
  latestScan: NdrTrackingScan | null; // most recent scan — shown compact in the cell
  timeline: NdrTrackingScan[]; // most recent first, capped — shown in the hover
  error?: string;
}

// Signals an actual delivery attempt (vs. just in-transit movement) happened.
const ATTEMPTED_STATUS_RE = /out.?for.?delivery|undelivered|delivery.?attempt|consignee|reattempt/i;
const TIMELINE_LIMIT = 6;

// Courier phrases that mean "customer refused delivery" or "order was
// cancelled in transit" — a confirmed reason, not just an NDR. Shared by
// NDR's "Cancelled" call-button override AND the RTO tab's Reason column
// (app/[store]/shipping/page.tsx, RTOTab) — one editable list for both, per
// the explicit "reuse, don't rebuild" ask. Each entry pairs the raw
// courier text to match (case-insensitive substring) with a friendly label
// for display. Deliberately a plain array (not a fetched/AI-derived list)
// so new courier-specific wording can be appended without touching the
// matching logic.
export const REFUSAL_PHRASES: { match: string; label: string }[] = [
  { match: "CONSIGNEE REFUSED TO ACCEPT", label: "Consignee refused to accept" },
  { match: "REFUSAL CONFIRMATION CODE VERIFIED", label: "Refusal confirmation code verified" },
  { match: "ORDER CANCELLED", label: "Order cancelled" },
  { match: "CODE VERIFIED CANCELLATION", label: "Cancellation code verified" },
  { match: "CANCELLED BY CUSTOMER", label: "Cancelled by customer" },
  { match: "CUSTOMER REFUSED", label: "Customer refused" },
  { match: "REFUSED DELIVERY", label: "Refused delivery" },
];

function matchRefusalPhrase(text: string | null | undefined): string | null {
  if (!text) return null;
  const norm = text.trim().toUpperCase();
  const hit = REFUSAL_PHRASES.find((p) => norm.includes(p.match));
  return hit ? hit.label : null;
}

// process-local, short-lived — the NDR tab fetches tracking once per mount;
// this just protects against a fast re-mount / duplicate tab switch re-hitting
// the panel for the same ~23 AWBs within a few minutes.
const trackCache = new Map<string, { at: number; tracking: NdrTracking }>();
const TRACK_CACHE_TTL_MS = 3 * 60_000;

function normalizeTrackRow(awb: string, row: WebparexTrackRow | undefined): NdrTracking {
  const rawScans = row?.scan ?? [];
  const scans: NdrTrackingScan[] = rawScans.map((s) => ({
    date: s.date ?? null, time: s.time ?? null, location: s.location ?? null, status: s.status ?? null,
  }));
  const briefAttempted = (row?.brief_details ?? []).some((b) => b.status && /OUT_FOR_DELIVERY|UNDELIVERED/i.test(b.status));
  const scanAttempted = scans.some((s) => s.status && ATTEMPTED_STATUS_RE.test(s.status));
  // Refusal/cancellation matching: every scan's status + remark/comment (if
  // present) plus brief_details' status — the full scan-detail text, not
  // just the top-level current_status. Today's live payload only carries
  // `status` per scan, but remark/comment are checked too in case a courier
  // starts sending refusal codes there instead. First match wins (scans
  // checked newest-first per the API's own ordering).
  let refusalReason: string | null = null;
  for (const s of rawScans) {
    refusalReason = matchRefusalPhrase(s.status) ?? matchRefusalPhrase(s.remark) ?? matchRefusalPhrase(s.comment);
    if (refusalReason) break;
  }
  if (!refusalReason) {
    for (const b of row?.brief_details ?? []) {
      refusalReason = matchRefusalPhrase(b.status);
      if (refusalReason) break;
    }
  }
  const refused = refusalReason !== null;
  return {
    ok: true,
    awb,
    currentStatus: row?.current_status ?? null,
    expectedDeliveryDate: row?.expected_delivery_date ?? null,
    attempted: briefAttempted || scanAttempted,
    refused,
    refusalReason,
    latestScan: scans[0] ?? null,
    timeline: scans.slice(0, TIMELINE_LIMIT),
  };
}

async function fetchOneTracking(store: StoreId, awb: string, token: string): Promise<NdrTracking> {
  const cacheKey = `${store}:${awb}`;
  const cached = trackCache.get(cacheKey);
  if (cached && Date.now() - cached.at < TRACK_CACHE_TTL_MS) return cached.tracking;
  try {
    const params = new URLSearchParams({ awb_number: awb, refresh: "false", from: "WEB" });
    // LOW priority — this is the ~23-call burst that collides with other
    // webparex traffic; let interactive actions (Sync Statuses, Cancel) cut
    // ahead of it in the shared queue instead of starving them.
    const resp = await webparexFetch<WebparexTrackResponse>(`${WEBPAREX_BASE}${WEBPAREX_TRACK_ENDPOINT}?${params.toString()}`, { method: "GET" }, token, { priority: WEBPAREX_PRIORITY.LOW });
    const tracking = normalizeTrackRow(awb, resp.data?.[0]);
    trackCache.set(cacheKey, { at: Date.now(), tracking });
    return tracking;
  } catch (err) {
    // Degrade gracefully — a single bad/rate-limited AWB shouldn't break the
    // whole NDR Comments column; the cell just shows "tracking unavailable".
    return {
      ok: false, awb, currentStatus: null, expectedDeliveryDate: null, attempted: false, refused: false, refusalReason: null,
      latestScan: null, timeline: [], error: err instanceof Error ? err.message : String(err),
    };
  }
}

// Small concurrency pool (~6) over webparexFetch — the NDR list is ~23 orders,
// well under Shipmozo's real ~500req/30s rate limit even fetched on every tab
// load; pooling just keeps a single tab-load from firing 23 requests at once.
export async function fetchNdrTrackingBulk(store: StoreId, awbs: string[]): Promise<Record<string, NdrTracking>> {
  const token = await getWebparexToken();
  const uniqueAwbs = [...new Set(awbs.filter(Boolean))];
  const result: Record<string, NdrTracking> = {};
  const POOL_SIZE = 6;
  let cursor = 0;
  async function worker() {
    while (cursor < uniqueAwbs.length) {
      const awb = uniqueAwbs[cursor++];
      result[awb] = await fetchOneTracking(store, awb, token);
    }
  }
  await Promise.all(Array.from({ length: Math.min(POOL_SIZE, uniqueAwbs.length) }, worker));
  return result;
}

/* ─────────────────────────── Ticket conversation ─────────────────────────── */
// Confirmed live shape of GET /customer/ticket/details?id={numeric id}&from=WEB
// (captured 2026-08-18, id=920758 — the same numeric id webparex's order list
// exposes as user_ticket_id, NOT the "#RA..." ticket_id string):
// { result, message, data: [{ id, ticket_id: "#RA920758", category, created_at,
//   last_updated, status: "Open"|..., order_id, awb_number,
//   chat_details: [{ action_by: "USER"|..., comment, created_at, attached_file,
//   attached_files, file_type, profile }] }] }
//
// Send (write) confirmed 2026-08-18 — POST /customer/ticket/update?from=WEB,
// multipart form fields { id: <same numeric id as GET>, comment }. Live-tested
// against ticket id=920758: response {result:"1",message:"Updated
// Successfully",data:[]}, and the new comment showed up in a follow-up
// ticket/details call. Same result/message success shape as ticket/create.

interface WebparexTicketChatMessage {
  action_by?: string;
  comment?: string;
  created_at?: string;
}

interface WebparexTicketDetailsRow {
  id?: number;
  ticket_id?: string;
  category?: string;
  created_at?: string;
  last_updated?: string;
  status?: string;
  order_id?: string;
  awb_number?: string;
  chat_details?: WebparexTicketChatMessage[];
}

interface WebparexTicketDetailsResponse {
  result?: string;
  status?: string;
  message?: string;
  data?: WebparexTicketDetailsRow[];
}

export interface NdrTicketMessage {
  sender: string | null;
  text: string | null;
  createdAt: string | null;
}

export interface NdrTicketConversation {
  ok: boolean;
  ticketId: string | null; // e.g. "#RA920758"
  category: string | null;
  status: string | null; // "Open" / "Closed"
  createdAt: string | null;
  lastUpdated: string | null;
  messages: NdrTicketMessage[];
  error?: string;
}

export async function fetchTicketConversation(id: string): Promise<NdrTicketConversation> {
  const empty = { ticketId: null, category: null, status: null, createdAt: null, lastUpdated: null, messages: [] };
  try {
    const token = await getWebparexToken();
    const params = new URLSearchParams({ id, from: "WEB" });
    const resp = await webparexFetch<WebparexTicketDetailsResponse>(`${WEBPAREX_BASE}${WEBPAREX_TICKET_DETAILS_ENDPOINT}?${params.toString()}`, { method: "GET" }, token);
    const row = resp.data?.[0];
    if (!row) return { ok: false, ...empty, error: "Ticket not found" };
    return {
      ok: true,
      ticketId: row.ticket_id ?? null,
      category: row.category ?? null,
      status: row.status ?? null,
      createdAt: row.created_at ?? null,
      lastUpdated: row.last_updated ?? null,
      messages: (row.chat_details ?? []).map((m) => ({ sender: m.action_by ?? null, text: m.comment ?? null, createdAt: m.created_at ?? null })),
    };
  } catch (err) {
    return { ok: false, ...empty, error: err instanceof Error ? err.message : String(err) };
  }
}

interface WebparexTicketUpdateResponse {
  result?: string;
  status?: string;
  message?: string;
  data?: unknown[];
}

// Posts a new comment onto an existing ticket — same numeric `id` used by
// fetchTicketConversation above (NOT the "#RA..." ticket_id string).
export async function sendTicketComment({ ticketId, comment }: { ticketId: string; comment: string }): Promise<{ ok: boolean; message: string }> {
  const token = await getWebparexToken();
  const form = new FormData();
  form.append("id", ticketId);
  form.append("comment", comment);
  // NOTE: do NOT set a Content-Type header manually — same reason as
  // createReattemptTicket's form above: fetch derives the multipart boundary
  // from the FormData instance itself.
  const resp = await webparexFetch<WebparexTicketUpdateResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_TICKET_UPDATE_ENDPOINT}?from=WEB`,
    { method: "POST", body: form },
    token
  );
  console.log(`[shipmozo ndr] ticket-comment id=${ticketId} ->`, JSON.stringify(resp));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Comment sent" : "Failed to send comment") };
}
