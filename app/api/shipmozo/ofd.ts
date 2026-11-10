// "Out For Delivery" monitoring list — real webparex.in panel endpoint, same
// pattern as ndr.ts (this file mirrors it) but a different fixed filter:
// SCHEDULED + webparex_status OUT_FOR_DELIVERY + not RTO + FORWARD, sorted
// by created_at. Confirmed live 2026-08-19 against the real endpoint (200,
// real rows, same GET /customer/orders shape NDR uses — no separate
// endpoint). Read-only monitoring — no reattempt/RTO/call actions here, only
// ticket VISIBILITY, which reuses ndr.ts's fetchTicketConversation /
// sendTicketComment as-is (those are generic ticket-by-numeric-id lookups,
// not NDR-specific — see /api/shipmozo/ndr/ticket for the shared route).
import type { StoreId } from "../../../lib/stores";
import { getDb } from "../../../lib/db";
import { WEBPAREX_BASE, getWebparexToken, webparexFetch, defaultDateRange } from "./webparex-client";

const WEBPAREX_ORDERS_ENDPOINT = "/customer/orders";
const WEBPAREX_TICKET_LIST_ENDPOINT = "/customer/ticket";

// This exact filter combination — forward domestic shipments, scheduled,
// webparex_status OUT_FOR_DELIVERY, not already RTO — is the panel's own
// "Out For Delivery" view. Fixed, not configurable; only date range varies.
const OFD_FIXED_PARAMS = {
  type: "DOM",
  order_status: "SCHEDULED",
  webparex_status: "OUT_FOR_DELIVERY",
  is_RTO: "NO",
  order_by: "created_at",
  order_process: "FORWARD",
  no_warehouse: "false",
  from: "WEB",
};

export interface OfdOrder {
  id: string;
  order: string | null; // Shopify order name, e.g. "#1946"
  customer: string | null;
  shipmozoId: string | null;
  awb: string | null;
  courier: string | null;
  type: string | null; // payment_type
  status: string | null; // webparex_status, "OUT_FOR_DELIVERY"
  cost: number | null;
  estDelivery: string | null; // not present in this endpoint's response (confirmed live) — always null for now
  synced: string | null;
  ticketId: string | null; // user_ticket_id, if the panel has one raised
  ticketStatus: string | null; // "Open" / "Resolved" / "Closed" — joined from the ticket list, null if no ticket
  // Panel's own buyer_detail carries phone directly — used straight from the
  // row, unlike the local-DB join below, so it still works for Custom-channel
  // orders with no local Order row.
  customerPhone: string | null;
  // Local Order table join (by ref_order_id == Order.name), for the Customer
  // hover tooltip's product/date detail — same pattern as ndr.ts.
  orderCreatedAt: string | null;
  lineItems: { title: string; quantity: number }[] | null;
  // webparex order_tags plus the local Shopify order's tags, so a PPCOD
  // order shows as "Partial Paid" (lib/paymentType.ts).
  tags: string[];
}

interface WebparexBuyerDetail {
  name?: string;
  phone?: string;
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
  status?: string;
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

function normalizeRow(row: WebparexOrderRow): OfdOrder {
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
    ticketStatus: null, // filled in by joinTicketStatuses
    customerPhone: row.buyer_detail?.phone || null,
    orderCreatedAt: null,
    lineItems: null,
    tags: Array.isArray(row.order_tags) ? row.order_tags : [],
  };
}

// Order.lineItems is a JSON snapshot (title/quantity) — same shape/parse as
// ndr.ts / /api/shipmozo/shipments/route.ts.
function parseLineItems(raw: string): { title: string; quantity: number }[] | null {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return arr.map((li) => ({ title: String(li.title ?? "Item"), quantity: Number(li.quantity ?? 1) }));
  } catch {
    return null;
  }
}

async function joinLocalOrderData(store: StoreId, orders: OfdOrder[]): Promise<void> {
  const names = [...new Set(orders.map((o) => o.order).filter((n): n is string => Boolean(n)))];
  if (names.length === 0) return;
  const db = getDb(store);
  const rows = await db.order.findMany({ where: { name: { in: names } }, select: { name: true, createdAt: true, lineItems: true, tags: true } });
  const byName = new Map(rows.map((r) => [r.name, r]));
  for (const o of orders) {
    const match = o.order ? byName.get(o.order) : undefined;
    if (!match) continue;
    o.orderCreatedAt = match.createdAt ? match.createdAt.toISOString() : null;
    o.lineItems = parseLineItems(match.lineItems);
    try {
      const shopifyTags = JSON.parse(match.tags);
      if (Array.isArray(shopifyTags)) o.tags = [...new Set([...o.tags, ...shopifyTags.map(String)])];
    } catch { /* malformed tags JSON: keep the webparex tags only */ }
  }
}

// Ticket status per order — the orders list only carries user_ticket_id (a
// bare numeric id), not its status, so the Tickets column needs a second
// call. Fetched ONCE per list load (paginated, no status filter — confirmed
// live 2026-08-19 this returns Open/Resolved/Closed all together, not just
// open ones like ndr.ts's reattempt-dedup fetch does), keyed by the ticket's
// numeric `id` (same id as user_ticket_id / what fetchTicketConversation
// takes) — not per-row, not per-hover.
async function joinTicketStatuses(orders: OfdOrder[], dateFrom: string, dateTo: string): Promise<void> {
  const ticketIds = new Set(orders.map((o) => o.ticketId).filter((t): t is string => Boolean(t)));
  if (ticketIds.size === 0) return;
  const token = await getWebparexToken();
  const statusById = new Map<string, string>();
  let page = 1;
  const MAX_PAGES = 20;
  while (page <= MAX_PAGES) {
    const params = new URLSearchParams({ page: String(page), date: `${dateFrom} to ${dateTo}`, from: "WEB" });
    const resp = await webparexFetch<WebparexTicketListResponse>(`${WEBPAREX_BASE}${WEBPAREX_TICKET_LIST_ENDPOINT}?${params.toString()}`, { method: "GET" }, token);
    for (const row of resp.data ?? []) {
      if (row.status) statusById.set(String(row.id), row.status);
    }
    const totalPages = resp.total_pages ?? 1;
    if (!resp.next_page_url || page >= totalPages) break;
    page++;
  }
  for (const o of orders) {
    if (o.ticketId) o.ticketStatus = statusById.get(o.ticketId) ?? null;
  }
}

const listCache = new Map<string, { at: number; orders: OfdOrder[]; total: number }>();
const LIST_CACHE_TTL_MS = 5 * 60_000;

export interface OfdListResult {
  ok: boolean;
  orders: OfdOrder[];
  total: number;
  error?: string;
  stage?: "webparex-list";
}

export async function listOutForDeliveryOrders({
  store,
  force,
  dateFrom,
  dateTo,
}: {
  store: StoreId;
  force?: boolean;
  dateFrom?: string;
  dateTo?: string;
}): Promise<OfdListResult> {
  const defaults = defaultDateRange();
  const resolvedDateFrom = dateFrom ?? defaults.dateFrom;
  const resolvedDateTo = dateTo ?? defaults.dateTo;
  const cacheKey = `${store}:${resolvedDateFrom}:${resolvedDateTo}`;

  const cached = listCache.get(cacheKey);
  if (!force && cached && Date.now() - cached.at < LIST_CACHE_TTL_MS) {
    return { ok: true, orders: cached.orders, total: cached.total };
  }

  try {
    console.log(`[shipmozo ofd] stage=webparex-list brand=${store} range=${resolvedDateFrom}..${resolvedDateTo}`);
    const token = await getWebparexToken();
    const orders: OfdOrder[] = [];
    let total = 0;
    let page = 1;
    const MAX_PAGES = 50; // safety cap, same as ndr.ts
    while (page <= MAX_PAGES) {
      const params = new URLSearchParams({ ...OFD_FIXED_PARAMS, date: `${resolvedDateFrom} to ${resolvedDateTo}`, page: String(page) });
      const resp = await webparexFetch<WebparexOrdersResponse>(`${WEBPAREX_BASE}${WEBPAREX_ORDERS_ENDPOINT}?${params.toString()}`, { method: "GET" }, token);
      total = resp.total ?? total;
      const rows = resp.data ?? [];
      for (const row of rows) orders.push(normalizeRow(row));
      const totalPages = resp.total_pages ?? 1;
      const hasNext = Boolean(resp.next_page_url) && page < totalPages;
      console.log(`[shipmozo ofd] webparex page ${page}/${totalPages} — ${rows.length} rows (total=${total})`);
      if (!hasNext) break;
      page++;
    }

    await joinLocalOrderData(store, orders);
    await joinTicketStatuses(orders, resolvedDateFrom, resolvedDateTo);
    listCache.set(cacheKey, { at: Date.now(), orders, total });
    console.log(`[shipmozo ofd] done brand=${store} total=${total} fetched=${orders.length}`);
    return { ok: true, orders, total };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[shipmozo ofd] fatal at stage=webparex-list brand=${store}:`, message);
    return { ok: false, orders: [], total: 0, error: message, stage: "webparex-list" };
  }
}
