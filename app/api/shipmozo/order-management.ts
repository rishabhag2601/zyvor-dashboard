// Order Management (Print Labels tab) — actions on already-booked orders
// (pickup-scheduled + shipped): manifest, invoice, tags, cancel. All keyed by
// webparex's internal numeric `id` (same one label/cancel/print-labels use —
// NOT order_id/AWB). Body params for manifest/invoice/tags below are as
// captured live by the user from the Shimozo panel's own DevTools — response
// shapes are NOT yet confirmed (no live capture existed for those at the time
// this was written), so every call logs its raw response for shape capture
// on first real use, and callers read defensively (multiple possible field
// names) rather than assuming one exact shape.
import { WEBPAREX_BASE, WEBPAREX_PRIORITY, getWebparexToken, webparexFetch, webparexFetchWithRetry, toISTDateOnly } from "./webparex-client";
import type { PrismaClient } from "@prisma/client";

const WEBPAREX_ORDERS_ENDPOINT = "/customer/orders";
const WEBPAREX_MANIFEST_ENDPOINT = "/customer/manifest/generate";
const WEBPAREX_PRODUCTS_ENDPOINT = "/customer/order/product";
const WEBPAREX_INVOICE_ENDPOINT = "/customer/order/invoice";
const WEBPAREX_TAGS_LIST_ENDPOINT = "/customer/order-tags";
const WEBPAREX_TAG_SET_ENDPOINT = "/customer/order/tag";
// Confirmed live 2026-08-25 via a read-only GET (no args needed — this is a
// static account-wide catalog, not per-order): 37 rows, each keyed by
// courier_company_service_type_id (e.g. 11 = "Delhivery Surface 0.5Kg", 7 =
// "BlueDart Air 0.5 KG", 55 = "Amazon ATS"). This is a DIFFERENT id space
// from both v1 rate-calculator's id AND webparex's own courier_company_id —
// it's specifically what bulk-assign's courier_company_service_type_id
// parameter expects, confirmed by the fact the ids above match the exact
// values named in the bulk-assign spec.
const WEBPAREX_ORDER_PROCESSING_ENDPOINT = "/customer/order/processing";
// Captured by the user from the panel's own bulk-assign action (not
// guessed) — see BulkAssignCourierModal in shipping/page.tsx for the exact
// request this builds. Response shape is UNCONFIRMED (never called for
// real, per explicit instruction never to fire a live bulk-assign during
// development) — bulkAssignCourier() below parses defensively.
const WEBPAREX_BULK_ASSIGN_ENDPOINT = "/customer/order/bulk-assign";
// Confirmed live 2026-09-05 (real GET, no test data): bulk-assign is
// genuinely async on webparex's side — it's processed as an uploaded CSV job
// (each row's `file_name` proves it) and only shows up here, with real
// valid_record/invalid_record counts, once status is "COMPLETED". This is
// the only place the true per-batch result exists; bulk-assign's own POST
// response (above) does NOT reliably carry a per-order breakdown.
const WEBPAREX_ACTIVITY_LOG_ENDPOINT = "/customer/activity-log";
// Label action's real endpoint — confirmed live 2026-08-25 (order #2307,
// internalId 18158093): POST {ids: "<internalId>", mode: "p1"} -> same
// {result, message, data:[{file_url}]} shape as manifest/invoice above.
// mode "p1" is the A4 bordered label-cum-invoice (Ship To + AWB barcode +
// Hsn/Item/Qty/Amount table + amount-in-words) — decompressed and read the
// actual PDF content stream to confirm, not guessed. `ids` is webparex's
// internal numeric id (the SAME id manifest/invoice/tags/cancel use), NOT
// the AWB — confirmed because 18158093 (the value the panel calls this
// order's "Invoice No") is exactly this order's resolveShimozoInternalId,
// and the returned PDF's own AWB field matches this order's real AWB.
const WEBPAREX_LABEL_ENDPOINT = "/customer/order/label";

interface WebparexListRow {
  id?: number;
  order_id?: string;
  ref_order_id?: string;
}
interface WebparexListResponse {
  data?: WebparexListRow[];
  total_pages?: number;
  next_page_url?: string | null;
}

// Self-heal for a missing shimozoInternalId — a TARGETED lookup, not a full
// sync: narrows the /customer/orders list query to a small window around
// this order's own orderDate (same endpoint the bulk sync uses, just scoped
// tight enough to normally be 1 page instead of ~10 for the whole dataset).
export async function resolveShimozoInternalId(
  db: PrismaClient,
  shipment: { id: number; orderId: string | null; shopifyOrderName: string | null; orderDate: Date | null; shimozoInternalId: number | null }
): Promise<number | null> {
  if (shipment.shimozoInternalId) return shipment.shimozoInternalId;
  const token = await getWebparexToken();
  const center = shipment.orderDate ?? new Date();
  const from = toISTDateOnly(new Date(center.getTime() - 3 * 86400_000));
  const to = toISTDateOnly(new Date(Math.min(center.getTime() + 3 * 86400_000, Date.now())));

  let page = 1;
  const MAX_PAGES = 5;
  let found: number | null = null;
  while (page <= MAX_PAGES) {
    const params = new URLSearchParams({ type: "DOM", date: `${from} to ${to}`, page: String(page), order_by: "created_at", from: "WEB", no_warehouse: "false" });
    const resp = await webparexFetchWithRetry<WebparexListResponse>(`${WEBPAREX_BASE}${WEBPAREX_ORDERS_ENDPOINT}?${params.toString()}`, { method: "GET" }, token);
    const rows = resp.data ?? [];
    const match = rows.find((r) => (shipment.orderId && r.order_id === shipment.orderId) || (shipment.shopifyOrderName && r.ref_order_id === shipment.shopifyOrderName));
    if (match?.id) { found = match.id; break; }
    const totalPages = resp.total_pages ?? 1;
    if (!resp.next_page_url || page >= totalPages) break;
    page++;
  }
  console.log(`[order-mgmt] self-heal shimozoInternalId orderId=${shipment.orderId} -> ${found ?? "not found"} (${page} page(s) scanned)`);
  if (found) {
    await db.shipment.update({ where: { id: shipment.id }, data: { shimozoInternalId: found } });
  }
  return found;
}

interface WebparexGenericResponse {
  result?: string;
  status?: string;
  message?: string;
  data?: unknown;
}

// Best-effort extraction of a downloadable URL from an unconfirmed response
// shape — checks the common field names Shimozo's other doc endpoints use
// (file_url on label/print-labels) plus a few likely variants.
function extractDocUrl(data: unknown): string | null {
  const candidates: unknown[] = Array.isArray(data) ? data : [data];
  for (const c of candidates) {
    if (c && typeof c === "object") {
      const o = c as Record<string, unknown>;
      for (const key of ["file_url", "manifest_url", "invoice_url", "url", "pdf_url"]) {
        const v = o[key];
        if (typeof v === "string" && v) return v;
      }
    }
  }
  return null;
}

export async function generateManifest(ids: number[]): Promise<{ ok: boolean; message: string; url: string | null; raw: unknown }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_MANIFEST_ENDPOINT}?from=WEB`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: ids.join(",") }) },
    token
  );
  console.log(`[order-mgmt manifest] ids=${ids.join(",")} ->`, JSON.stringify(resp).slice(0, 500));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Manifest generated" : "Manifest generation failed"), url: extractDocUrl(resp.data), raw: resp };
}

// Label action — the A4 label-cum-invoice (mode "p1"), replacing the old v1
// get-order-label PNG preview for the Label button. Single-order only (one
// webparex call), HIGH priority through the shared rate-limit queue like
// bulk-assign — this is an interactive user action, not a background sync.
export async function getOrderLabelInvoice(internalId: number): Promise<{ ok: boolean; message: string; url: string | null; raw: unknown }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_LABEL_ENDPOINT}?from=WEB`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: String(internalId), mode: "p1" }) },
    token,
    { priority: WEBPAREX_PRIORITY.HIGH }
  );
  console.log(`[order-mgmt label] id=${internalId} mode=p1 ->`, JSON.stringify(resp).slice(0, 500));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Label generated" : "Label generation failed"), url: extractDocUrl(resp.data), raw: resp };
}

// Bulk variant — confirmed live 2026-08-25 (3 real orders, ids
// "18158093,18158094,18158096"): webparex's /customer/order/label accepts a
// COMMA-JOINED ids list and returns ONE multi-page PDF, one page per id, in
// the SAME order the ids were given (verified by decoding each page's own
// AWB text — page order matched id order exactly). This means bulk needs
// only ONE panel call for a whole run (not a per-order loop), which is why
// this replaces the old per-AWB v1 PNG loop entirely. NORMAL priority (not
// HIGH like the single-order action) — this is a background/bulk action,
// not a blocking interactive click.
export async function getOrderLabelInvoiceBatch(internalIds: number[]): Promise<{ ok: boolean; message: string; url: string | null; raw: unknown }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_LABEL_ENDPOINT}?from=WEB`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: internalIds.join(","), mode: "p1" }) },
    token,
    { priority: WEBPAREX_PRIORITY.NORMAL }
  );
  console.log(`[order-mgmt label batch] ids=${internalIds.join(",")} (${internalIds.length} orders) ->`, JSON.stringify(resp).slice(0, 500));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Label batch generated" : "Label batch generation failed"), url: extractDocUrl(resp.data), raw: resp };
}

export interface WebparexInvoiceProduct {
  id: number | string;
  name?: string;
  hsn?: string;
  gst?: string;
}

export async function getOrderProducts(id: number): Promise<{ ok: boolean; message: string; products: WebparexInvoiceProduct[]; raw: unknown }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_PRODUCTS_ENDPOINT}?from=WEB`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: String(id) }) },
    token
  );
  console.log(`[order-mgmt order/product] id=${id} ->`, JSON.stringify(resp).slice(0, 500));
  const ok = resp.result === "1";
  const rawList = Array.isArray(resp.data) ? resp.data : [];
  const products: WebparexInvoiceProduct[] = rawList.map((p) => {
    const o = p as Record<string, unknown>;
    return {
      id: (o.id ?? o.product_id ?? "") as number | string,
      name: (o.name ?? o.title ?? o.product_name ?? "") as string,
      hsn: (o.hsn ?? o.hsn_code ?? "") as string,
      gst: (o.gst ?? "3") as string,
    };
  });
  return { ok, message: resp.message ?? "", products, raw: resp };
}

export async function getOrderInvoice(id: number, products: { id: number | string; hsn: string; gst: string }[]): Promise<{ ok: boolean; message: string; url: string | null; raw: unknown }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_INVOICE_ENDPOINT}?from=WEB`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids: String(id), product: JSON.stringify(products), mode: "p1" }),
    },
    token
  );
  console.log(`[order-mgmt invoice] id=${id} products=${products.length} ->`, JSON.stringify(resp).slice(0, 500));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Invoice generated" : "Invoice generation failed"), url: extractDocUrl(resp.data), raw: resp };
}

export interface WebparexOrderTag {
  id: string;
  name: string;
}

export async function getAvailableOrderTags(): Promise<{ ok: boolean; tags: WebparexOrderTag[] }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(`${WEBPAREX_BASE}${WEBPAREX_TAGS_LIST_ENDPOINT}?from=WEB`, { method: "GET" }, token);
  console.log(`[order-mgmt order-tags] ->`, JSON.stringify(resp).slice(0, 500));
  const rawList = Array.isArray(resp.data) ? resp.data : [];
  const tags: WebparexOrderTag[] = rawList.map((t) => {
    const o = t as Record<string, unknown>;
    return { id: String(o.id ?? o.tag_id ?? ""), name: String(o.name ?? o.tag_name ?? "") };
  }).filter((t) => t.id && t.name);
  return { ok: resp.result === "1", tags };
}

export async function setOrderTags(id: number, tagIds: string[]): Promise<{ ok: boolean; message: string; raw: unknown }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_TAG_SET_ENDPOINT}?from=WEB`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: String(id), tag_ids: tagIds }) },
    token
  );
  console.log(`[order-mgmt order/tag] id=${id} tag_ids=${tagIds.join(",")} ->`, JSON.stringify(resp).slice(0, 500));
  const ok = resp.result === "1";
  return { ok, message: resp.message ?? (ok ? "Tags updated" : "Tag update failed"), raw: resp };
}

export interface WebparexCourierCatalogItem {
  id: number; // courier_company_service_type_id — the ONLY id bulk-assign accepts
  courierCompanyId: number;
  name: string;
  courierType: string;
  minWeight: string;
  pickupsAutomaticallyScheduled: string; // "YES" | "NO"
  message: string; // e.g. "Recommended", "Only Thermal Label accepted"
  description: string;
}

export async function getCourierProcessingCatalog(): Promise<{ ok: boolean; couriers: WebparexCourierCatalogItem[] }> {
  const token = await getWebparexToken();
  const resp = await webparexFetch<WebparexGenericResponse>(
    `${WEBPAREX_BASE}${WEBPAREX_ORDER_PROCESSING_ENDPOINT}?from=WEB`,
    { method: "GET" },
    token,
    { priority: WEBPAREX_PRIORITY.NORMAL }
  );
  console.log(`[order-mgmt order/processing] ->`, JSON.stringify(resp).slice(0, 300));
  const rawList = Array.isArray(resp.data) ? resp.data : [];
  const couriers: WebparexCourierCatalogItem[] = rawList
    .map((c) => {
      const o = c as Record<string, unknown>;
      return {
        id: Number(o.courier_company_service_type_id),
        courierCompanyId: Number(o.courier_company_id),
        name: String(o.name ?? ""),
        courierType: String(o.courier_type ?? o.type ?? ""),
        minWeight: String(o.min_weight ?? ""),
        pickupsAutomaticallyScheduled: String(o.pickups_automatically_scheduled ?? "NO"),
        message: String(o.message ?? ""),
        description: String(o.description ?? ""),
      };
    })
    .filter((c) => c.id && c.name);
  return { ok: resp.result === "1", couriers };
}

export interface BulkAssignTarget {
  shipmentId: number;
  internalId: number;
}

export interface BulkAssignResultRow {
  shipmentId: number;
  internalId: number;
  ok: boolean;
  note: string;
}

// Response shape is UNCONFIRMED — bulk-assign has never been called for real
// (explicit instruction: no live test of this endpoint). Parses defensively:
// looks for a per-row breakdown under a few plausible shapes (data[]/
// order_detail[]/success[]+failed[]) matched back to our targets by internal
// id; if none of those shapes are present, falls back to ONE aggregate
// verdict for every target from the top-level `result` — never invents a
// per-order "confirmed" verdict the response didn't actually contain. The
// caller (bulk-assign-courier route) does NOT write this verdict to the DB —
// real state only ever comes from fetchAndReconcilePickupPending, the same
// trusted webparex reconcile the Print Labels tab already uses.
export async function bulkAssignCourier(
  targets: BulkAssignTarget[],
  courierCompanyServiceTypeId: number,
  pickupAddressId: number,
  returnAddressId: number
): Promise<{ ok: boolean; message: string; raw: unknown; rows: BulkAssignResultRow[] }> {
  const token = await getWebparexToken();
  const ids = targets.map((t) => t.internalId).join(",");
  const resp = await webparexFetch<WebparexGenericResponse & { order_detail?: unknown[]; success?: unknown[]; failed?: unknown[] }>(
    `${WEBPAREX_BASE}${WEBPAREX_BULK_ASSIGN_ENDPOINT}?from=WEB`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ids,
        courier_company_service_type_id: courierCompanyServiceTypeId,
        uc_id: "",
        pickup_address_id: pickupAddressId,
        return_address_id: returnAddressId,
      }),
    },
    token,
    { priority: WEBPAREX_PRIORITY.HIGH }
  );
  console.log(`[order-mgmt bulk-assign] ids=${ids} courier=${courierCompanyServiceTypeId} pickup=${pickupAddressId} return=${returnAddressId} ->`, JSON.stringify(resp).slice(0, 1000));
  const ok = resp.result === "1";

  // Real live response captured 2026-08-25 (a genuine user Proceed click, not
  // a test call): {"result":"0","message":"Orders are already assigned.
  // Please refresh the page.","data":[]} — an EMPTY array. The previous
  // version of this parser checked only `Array.isArray(resp.data)`, which is
  // true even for `[]`, so it treated "empty array" as "a real per-row
  // breakdown that just doesn't mention any of our targets" and reported the
  // generic "Not present in bulk-assign response" note for every row —
  // completely swallowing webparex's own specific, actionable message. Fixed
  // to require a NON-EMPTY array before trusting it as a per-row source;
  // otherwise (missing OR empty) this falls back to resp.message for every
  // target, so a top-level rejection is never hidden behind a generic note.
  let rowsRaw: Record<string, unknown>[] | null = null;
  if (Array.isArray(resp.data) && resp.data.length > 0) rowsRaw = resp.data as Record<string, unknown>[];
  else if (Array.isArray(resp.order_detail) && resp.order_detail.length > 0) rowsRaw = resp.order_detail as Record<string, unknown>[];
  else if ((Array.isArray(resp.success) && resp.success.length > 0) || (Array.isArray(resp.failed) && resp.failed.length > 0)) {
    rowsRaw = [
      ...((resp.success ?? []) as Record<string, unknown>[]).map((r) => ({ ...r, __ok: true })),
      ...((resp.failed ?? []) as Record<string, unknown>[]).map((r) => ({ ...r, __ok: false })),
    ];
  }

  const aggregateNote = resp.message ?? (ok ? "Request accepted — response had no per-order breakdown, verify in panel." : "Bulk assign failed");

  const rows: BulkAssignResultRow[] = targets.map((t) => {
    const row = rowsRaw?.find((r) => Number(r.id) === t.internalId || String(r.order_id ?? "") === String(t.internalId));
    if (!row) {
      return {
        shipmentId: t.shipmentId,
        internalId: t.internalId,
        // A real (non-empty) per-row breakdown that simply omits this one
        // target is genuinely ambiguous (false); no breakdown at all (rowsRaw
        // null) means the aggregate result IS the verdict for every target.
        ok: rowsRaw ? false : ok,
        note: rowsRaw ? `Not present in bulk-assign response (${aggregateNote}) — check the panel before assuming it shipped.` : aggregateNote,
      };
    }
    const rOk = typeof row.__ok === "boolean" ? row.__ok : /success|assigned/i.test(String(row.status ?? row.result ?? ""));
    return { shipmentId: t.shipmentId, internalId: t.internalId, ok: rOk, note: String(row.message ?? row.reason ?? (rOk ? "Assigned" : "Not serviceable / failed")) };
  });

  return { ok, message: aggregateNote, raw: resp, rows };
}

export interface WebparexActivityLogRow {
  id: number;
  activityType: string;
  uploadedAt: string; // raw IST text, e.g. "5 Sep 2026, 06:32 PM" — parse with parseIstWebparexDatetime
  totalRecord: number;
  validRecord: number;
  invalidRecord: number;
  status: string; // "COMPLETED" is the only value confirmed live so far
}

// Real shape confirmed live 2026-09-05 (GET, page 1, activity_type=BULK_ASSIGN,
// no test batch fired): {result:"1", data:[{id, activity_type:"Bulk Assign",
// uploaded_at:"5 Sep 2026, 06:32 PM", total_record:7, valid_record:1,
// invalid_record:6, status:"COMPLETED", ...}], total_pages, ...}. Only page 1
// is fetched — bulk-assign-status polls this every few seconds right after a
// fresh submit, so the matching row is always among the most recent (page 1
// is newest-first per the sample).
export async function getBulkAssignActivityLog(dateFrom: string, dateTo: string): Promise<WebparexActivityLogRow[]> {
  const token = await getWebparexToken();
  const params = new URLSearchParams({ page: "1", activity_type: "BULK_ASSIGN", date: `${dateFrom} to ${dateTo}`, from: "WEB", _t: String(Date.now()) });
  const resp = await webparexFetch<WebparexGenericResponse & { data?: unknown[] }>(
    `${WEBPAREX_BASE}${WEBPAREX_ACTIVITY_LOG_ENDPOINT}?${params.toString()}`,
    { method: "GET" },
    token,
    { priority: WEBPAREX_PRIORITY.HIGH }
  );
  const rawList = Array.isArray(resp.data) ? resp.data : [];
  return rawList.map((r) => {
    const o = r as Record<string, unknown>;
    return {
      id: Number(o.id),
      activityType: String(o.activity_type ?? ""),
      uploadedAt: String(o.uploaded_at ?? ""),
      totalRecord: Number(o.total_record ?? 0),
      validRecord: Number(o.valid_record ?? 0),
      invalidRecord: Number(o.invalid_record ?? 0),
      status: String(o.status ?? ""),
    };
  });
}
