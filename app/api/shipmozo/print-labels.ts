// Print Labels — rebuilt 2026-08-24. Three changes from the prior version:
//  1. The pickup-pending LIST is still webparex (panel API) — no v1
//     equivalent exists for a bulk paginated list (v1 only has
//     get-order-detail, single order). But it's now also reconciled
//     (upserted) into our local Shipment table on every fetch, so the
//     Order Management table (order-management/list route) reflects the
//     live panel set instantly instead of waiting for the cron sync.
//  2. Label FETCH moved OFF webparex's undocumented bulk endpoint onto the
//     documented, stable v1 GET /get-order-label/{awb} (public/private key
//     auth, no token expiry, separate rate limit from webparex). This is
//     the high-volume call (one per order), so this is what actually cuts
//     webparex load.
//  3. Because v1 is fetched per-AWB under our own loop, each response maps
//     to EXACTLY one order — no more cross-order page reordering to guard
//     against (webparex's bulk endpoint didn't preserve submitted id order;
//     v1 has no such issue since there's nothing to reorder). This removes
//     the old PDF-content-sniffing (decodePageContent/isRealLabelPage) that
//     existed solely to detect and strip webparex's occasional non-label
//     pages — that failure mode doesn't exist here.
import { createHash } from "crypto";
import { PDFDocument, PDFArray, PDFDict, PDFName, PDFRawStream, decodePDFRawStream, type PDFPage } from "pdf-lib";
import { type StoreId, requireStoreInfo } from "../../../lib/stores";
import { getDb } from "../../../lib/db";
import { THERMAL_PAGE_WIDTH_PT, THERMAL_PAGE_HEIGHT_PT } from "../../../lib/labelSize";
import { WEBPAREX_BASE, WEBPAREX_PRIORITY, getWebparexToken, webparexFetch, defaultDateRange, floorDateFrom } from "./webparex-client";
import { getOrderLabelInvoiceBatch } from "./order-management";
import { buildPickListGrouped, countByCourier, renderPickListPdfPages } from "./pick-list";

// webparex's mode:"p1" label-cum-invoice PDF is A4, but the actual drawn
// content only occupies the upper-left portion of that page — confirmed
// live 2026-08-25 by decompressing the real content stream (order #2307)
// and scanning every line-draw (m/l) and text-position (Td) operator: content
// bbox x 11.5–289.8pt, y 454.6–822.1pt, leaving the whole right half and
// bottom third of the A4 page blank. No dedicated thermal/4x6 mode exists on
// this endpoint — tried mode values t1, t2, p2, thermal, 3, 4, plus size/
// page_size/label_type params; only "p1" (this) and "p2" (a DIFFERENT,
// still-A4 landscape layout, confirmed by a genuinely different byte size)
// do anything distinct — every other value silently falls back to p1's
// output byte-for-byte identical. So thermal output is produced client-side:
// crop to this content box (a few points of padding added on each edge as a
// safety margin against minor per-order variance — the box BORDERS are
// fixed-coordinate template lines, not auto-sized around the text, so this
// should hold across orders), then scale to fill an exact 288×432pt (4×6in)
// page — full bleed, matching the reference non_common_labels.pdf sizing.
// Bottom edge given extra margin (449 vs. the ~453-454.6pt border line
// measured across two different real orders, #2307 and #2308) — that
// border position shifted ~1.6pt between the two, presumably with address
// line-wrap count, so this leaves real headroom rather than the ~1pt this
// would otherwise have.
const LABEL_CONTENT_BBOX = { left: 9, bottom: 449, right: 292, top: 825 };

// Crops one source page (from a loaded webparex label PDF) to the content
// box above and adds it to destDoc as a full-bleed 4×6 page. Non-uniform
// scale (independent x/y) is intentional — task requirement is "no blank
// area", not "preserve aspect ratio" — and the source bbox's aspect (~0.76)
// is close enough to 4:6 (~0.67) that the skew is mild; barcodes encode data
// in bar WIDTH along one axis, so compressing the perpendicular axis doesn't
// affect scannability.
export async function addThermalLabelPage(destDoc: PDFDocument, srcPage: PDFPage): Promise<void> {
  const bbox = imageOnlyLabelBbox(srcPage.doc, srcPage) ?? LABEL_CONTENT_BBOX;
  const embedded = await destDoc.embedPage(srcPage, bbox);
  const page = destDoc.addPage([THERMAL_PAGE_WIDTH_PT, THERMAL_PAGE_HEIGHT_PT]);
  page.drawPage(embedded, { x: 0, y: 0, width: THERMAL_PAGE_WIDTH_PT, height: THERMAL_PAGE_HEIGHT_PT });
}

// Root cause of the "occasional wrong-item label mid-streak" bug (confirmed
// live 2026-08-30 by decoding real page content streams): webparex's batch
// /customer/order/label endpoint does NOT return pages in the submitted
// "ids" order, despite the prior comment on getOrderLabelInvoiceBatch
// claiming this was confirmed — that check happened to pass only because
// its 3 test ids were already in ascending order. A live test with ids
// deliberately submitted OUT of ascending order (spanning two different
// products: [2407, 2387, 2434, 2428, 2431]) came back sorted ascending by
// order ref regardless of submission order ([2387, 2407, 2428, 2431,
// 2434]) — verified by decompressing each returned page's own content
// stream and reading its AWB text. Whenever a 5-id chunk straddles a
// product-group boundary AND the two products' order numbers interleave,
// this silently inserts a page from the wrong product mid-streak. Fix:
// never trust page position — decode each returned page's own AWB text and
// match it to the order that AWB actually belongs to, then assemble the
// final PDF in the deterministic product-grouped order (flatOrders) only
// after ALL chunks have been fetched, keyed by that verified identity.
function extractPageText(doc: PDFDocument, page: PDFPage): string {
  const contents = page.node.Contents();
  if (!contents) return "";
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
  let text = "";
  for (const ref of refs) {
    const stream = doc.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) continue;
    try {
      text += Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
    } catch {
      // undecodable stream — this page just won't match any AWB below,
      // which correctly routes it through the "unmatched" failure path
      // instead of silently mispositioning it.
    }
  }
  return text;
}

// Some couriers' labels come back as ONE raster image with no text at all.
// Confirmed live 2026-10-08 on #3984 (ATS / Amazon Shipping): the page
// content is just a border rect plus "273.75 0 0 390 13.016 430.624 cm
// /I1 Do" (a 1216x1824 scan of Amazon's own 4x6 label). Two consequences:
// the AWB text match below can never find it, and LABEL_CONTENT_BBOX
// (bottom 449) would cut off the bottom ~19pt of the image. True when the
// page draws no text and places exactly one XObject.
function isImageOnlyPage(text: string): boolean {
  return !/\bBT\b|\bTj\b|\bTJ\b/.test(text) && (text.match(/\bDo\b/g) ?? []).length === 1;
}

// Crop box for an image-only label page: the image's own placement (from
// its "a 0 0 d e f cm" matrix) plus a small margin. Null for normal text
// labels, which keep LABEL_CONTENT_BBOX.
function imageOnlyLabelBbox(doc: PDFDocument, page: PDFPage): { left: number; bottom: number; right: number; top: number } | null {
  const text = extractPageText(doc, page);
  if (!isImageOnlyPage(text)) return null;
  const m = text.match(/([\d.]+)\s+0\s+0\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+cm\s*\/\S+\s+Do/);
  if (!m) return null;
  const [w, h, x, y] = m.slice(1, 5).map(Number);
  const pad = 2;
  return { left: x - pad, bottom: y - pad, right: x + w + pad, top: y + h + pad };
}

// Matches each order in a submitted chunk to its ACTUAL returned page by
// AWB text, not position. Returns a page→order map plus any orders whose
// AWB couldn't be found in any returned page (label batch genuinely
// dropped/miscounted that order — a real failure, not a matching bug).
function matchChunkPagesToOrders(chunkDoc: PDFDocument, chunk: PrintLabelOrder[]): { matched: Map<string, PDFPage>; unmatchedOrders: PrintLabelOrder[] } {
  const pageCount = chunkDoc.getPageCount();
  const pageTexts: string[] = [];
  for (let p = 0; p < pageCount; p++) pageTexts.push(extractPageText(chunkDoc, chunkDoc.getPage(p)));

  const matched = new Map<string, PDFPage>(); // awb -> page
  const usedPageIdx = new Set<number>();
  const unmatchedOrders: PrintLabelOrder[] = [];
  for (const order of chunk) {
    if (!order.awb) { unmatchedOrders.push(order); continue; }
    const foundIdx = pageTexts.findIndex((text, p) => !usedPageIdx.has(p) && text.includes(order.awb!));
    if (foundIdx === -1) { unmatchedOrders.push(order); continue; }
    usedPageIdx.add(foundIdx);
    matched.set(order.awb, chunkDoc.getPage(foundIdx));
  }
  return { matched, unmatchedOrders };
}

const WEBPAREX_ORDERS_ENDPOINT = "/customer/orders";

// Confirmed live 2026-08-15 — the only known way to filter to pickup-pending
// (pre-pickup) orders. Fixed; only date range varies per call. This is the
// SAME targeted call the panel's own pickup count reflects — one lightweight
// filtered page fetch, not a full order-history sync.
const PICKUP_PENDING_PARAMS = {
  type: "DOM",
  order_status: "SCHEDULED",
  webparex_status: "PICKUP_PENDING",
  order_by: "created_at",
  order_process: "FORWARD",
  no_warehouse: "false",
  from: "WEB",
};

interface WebparexBuyerDetail {
  name?: string;
}

export interface PickupPendingRow {
  id: number; // webparex internal id — not needed by v1 label fetch, still captured for shimozoInternalId (manifest/invoice/cancel use it)
  order_id?: string;
  ref_order_id?: string;
  awb_number?: string; // what the v1 label endpoint needs
  product_name?: string;
  courier?: string;
  buyer_detail?: WebparexBuyerDetail;
  warehouse_detail?: { id?: number | string; address_title?: string; city?: string }; // pickup warehouse — stored as Shipment.warehouseId for the Print Labels warehouse filter
}

interface PickupPendingResponse {
  result?: string;
  status?: string;
  message?: string;
  total?: number;
  total_pages?: number;
  next_page_url?: string | null;
  data?: PickupPendingRow[];
}

export interface PrintLabelOrder {
  id: number;
  order: string | null; // ref_order_id, e.g. "#1940"
  shipmozoId: string | null;
  awb: string | null;
  product: string; // display name (first-seen casing/whitespace for this product's normalized key)
  customer: string | null;
  courier: string | null;
}

export interface PickupPendingSummary {
  ok: boolean;
  total: number;
  products: { name: string; count: number }[];
  noId: { order: string | null; reason: string }[];
  error?: string;
}

async function fetchPickupPendingPage(page: number, dateFrom: string, dateTo: string, token: string, priority?: number): Promise<PickupPendingResponse> {
  const params = new URLSearchParams({ ...PICKUP_PENDING_PARAMS, date: `${dateFrom} to ${dateTo}`, page: String(page) });
  return webparexFetch<PickupPendingResponse>(`${WEBPAREX_BASE}${WEBPAREX_ORDERS_ENDPOINT}?${params.toString()}`, { method: "GET" }, token, { priority });
}

// Every row from the pickup-pending list, unpaginated — shared by label
// generation, the pick-list export, and the Order Management table's
// explicit Refresh, so all three always see the exact same order set.
export async function fetchAllPickupPendingRows(dateFrom: string, dateTo: string, token: string, priority?: number): Promise<{ rows: PickupPendingRow[]; total: number }> {
  const rows: PickupPendingRow[] = [];
  let total = 0;
  let page = 1;
  const MAX_PAGES = 50;
  while (page <= MAX_PAGES) {
    const resp = await fetchPickupPendingPage(page, dateFrom, dateTo, token, priority);
    total = resp.total ?? total;
    const pageRows = resp.data ?? [];
    rows.push(...pageRows);
    const totalPages = resp.total_pages ?? 1;
    if (!resp.next_page_url || page >= totalPages) break;
    page++;
  }
  return { rows, total };
}

// Upserts the live pickup-pending set into local Shipment rows — status,
// AWB, courier, internal id. Update-only (no row creation): a pickup-pending
// order always already has a local Shipment row (created by push-order when
// the Shopify order was first synced, long before it can reach AWB stage),
// so "insert from scratch" is never actually needed. Matched by orderId
// first, falling back to shopifyOrderName (same rebooking-tolerant pattern
// as shipments/sync/route.ts) — if NEITHER matches, the ref_order_id is
// reported back as unmatched rather than silently dropped, per the "no
// silent mismatches" requirement.
export async function reconcilePickupPendingToDb(store: StoreId, rows: PickupPendingRow[]): Promise<{ updated: number; unmatched: string[] }> {
  const db = getDb(store);
  let updated = 0;
  const unmatched: string[] = [];
  for (const row of rows) {
    if (!row.awb_number || (!row.order_id && !row.ref_order_id)) continue; // not actually printable yet — nothing useful to reconcile
    const data = {
      status: "pickup_scheduled",
      pickupScheduled: true,
      awbNumber: row.awb_number,
      courier: row.courier || undefined,
      shimozoInternalId: row.id || undefined,
      warehouseId: row.warehouse_detail?.id ? String(row.warehouse_detail.id) : undefined,
    };
    let count = 0;
    if (row.order_id) {
      count = (await db.shipment.updateMany({ where: { brand: store, provider: "shipmozo", orderId: row.order_id }, data })).count;
    }
    if (count === 0 && row.ref_order_id) {
      count = (await db.shipment.updateMany({ where: { brand: store, provider: "shipmozo", shopifyOrderName: row.ref_order_id }, data })).count;
    }
    if (count > 0) updated += count;
    else if (row.ref_order_id) unmatched.push(row.ref_order_id);
  }
  return { updated, unmatched };
}

// Convenience: fetch the live pickup-pending set AND reconcile it into the
// DB in one call — used by the explicit order-management/refresh route, the
// bulk-assign-courier route (needs a fresh AWB set right before assigning),
// and the label-generation route below (so labelPrintedAt marking always has
// a fresh AWB to key off). NOT called by order-management/list's GET anymore
// — that's DB-first now (see that route's comment); the background cron
// stage (syncPickupPendingReconcile in scripts/sync-zyvor.mjs) keeps the DB
// fresh instead. `priority` defaults to HIGH — every remaining caller is
// either an explicit interactive action (Refresh, bulk-assign) or gating a
// label fetch, all HIGH-tier per the shared limiter's tiering.
export async function fetchAndReconcilePickupPending(store: StoreId, dateFrom?: string, dateTo?: string, priority: number = WEBPAREX_PRIORITY.HIGH): Promise<{ rows: PickupPendingRow[]; total: number; unmatched: string[] }> {
  const defaults = defaultDateRange();
  const token = await getWebparexToken();
  const { rows, total } = await fetchAllPickupPendingRows(floorDateFrom(dateFrom), dateTo ?? defaults.dateTo, token, priority);
  const { unmatched } = await reconcilePickupPendingToDb(store, rows);
  return { rows, total, unmatched };
}

// Normalize for grouping only — trim + lowercase collapses casing/whitespace
// variants of the same product name into one group (confirmed the live data
// CAN carry both "Classic Hematite..." and "Classic hematite..." for the same
// item). The first-seen raw (trimmed) spelling is kept as the display name.
function normalizeProductKey(raw: string): string {
  return raw.trim().toLowerCase();
}

// Self-heal for rows with no AWB yet: this pickup-pending list endpoint is
// the ONLY confirmed source for it (no separate single-order lookup by
// ref_order_id has been captured live, and per this codebase's rule
// elsewhere, an unconfirmed endpoint/param never gets guessed). So "targeted
// retry" here means a fresh re-fetch of this same list, narrowed to just the
// still-missing ref_order_ids — catches the case where the panel had a
// transient gap on the first read that's gone by a second read moments
// later.
async function retryMissingAwbs(dateFrom: string, dateTo: string, token: string, missing: PickupPendingRow[]): Promise<Map<string, PickupPendingRow>> {
  const targets = new Set(missing.map((r) => r.ref_order_id).filter((r): r is string => Boolean(r)));
  const resolved = new Map<string, PickupPendingRow>();
  if (targets.size === 0) return resolved;
  await new Promise((r) => setTimeout(r, 500));
  const { rows } = await fetchAllPickupPendingRows(dateFrom, dateTo, token);
  for (const row of rows) {
    if (row.awb_number && row.ref_order_id && targets.has(row.ref_order_id)) resolved.set(row.ref_order_id, row);
  }
  return resolved;
}

// Fetches every pickup-pending row, groups by normalized product name,
// stable order by shipmozoId within each group. `selectedOrderNames`, when
// given (even empty), narrows the fetched rows down to just those
// ref_order_ids — the ticked subset from the Action-table checkboxes —
// before any grouping/self-heal happens, so every bulk output downstream
// (labels, pick-list, manifest) works off the identical filtered set.
// Undefined means "no selection passed" (unfiltered, all rows).
async function listGroupedPickupPending(dateFrom: string, dateTo: string, selectedOrderNames?: Set<string>): Promise<{ sortedKeys: string[]; groups: Map<string, PrintLabelOrder[]>; total: number; noId: { order: string | null; reason: string }[] }> {
  const token = await getWebparexToken();
  const { rows: allRows, total: allTotal } = await fetchAllPickupPendingRows(dateFrom, dateTo, token);
  const rows = selectedOrderNames ? allRows.filter((r) => r.ref_order_id && selectedOrderNames.has(r.ref_order_id)) : allRows;
  const total = selectedOrderNames ? rows.length : allTotal;
  console.log(`[print-labels] pickup-pending fetched ${rows.length} rows (total=${total})`);

  const noId: { order: string | null; reason: string }[] = [];
  const missingAwbRows: PickupPendingRow[] = [];
  const groups = new Map<string, PrintLabelOrder[]>();
  const displayName = new Map<string, string>();

  function addToGroup(row: PickupPendingRow): void {
    const rawProduct = (row.product_name || "Unknown product").trim();
    const key = normalizeProductKey(rawProduct);
    if (!displayName.has(key)) displayName.set(key, rawProduct);
    const order: PrintLabelOrder = {
      id: row.id,
      order: row.ref_order_id ?? null,
      shipmozoId: row.order_id ?? null,
      awb: row.awb_number ?? null,
      product: displayName.get(key)!,
      customer: row.buyer_detail?.name ?? null,
      courier: row.courier ?? null,
    };
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(order);
  }

  for (const row of rows) {
    if (!row.awb_number) { missingAwbRows.push(row); continue; }
    addToGroup(row);
  }

  if (missingAwbRows.length > 0) {
    console.log(`[print-labels] self-heal: retrying list fetch for ${missingAwbRows.length} order(s) with no AWB yet`);
    const resolved = await retryMissingAwbs(dateFrom, dateTo, token, missingAwbRows);
    for (const row of missingAwbRows) {
      const fresh = row.ref_order_id ? resolved.get(row.ref_order_id) : undefined;
      if (fresh) {
        console.log(`[print-labels] self-heal resolved AWB for ${row.ref_order_id} -> ${fresh.awb_number}`);
        addToGroup(fresh);
      } else {
        noId.push({ order: row.ref_order_id ?? null, reason: "no AWB from panel yet — retried once, still missing, cannot print" });
      }
    }
  }

  // Stable by shipmozoId within each product group.
  for (const list of groups.values()) list.sort((a, b) => (a.shipmozoId ?? "").localeCompare(b.shipmozoId ?? ""));

  const sortedKeys = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  return { sortedKeys, groups, total, noId };
}

export async function getPickupPendingSummary({ dateFrom, dateTo, selectedOrderNames }: { dateFrom?: string; dateTo?: string; selectedOrderNames?: string[] } = {}): Promise<PickupPendingSummary> {
  const defaults = defaultDateRange();
  const resolvedDateFrom = floorDateFrom(dateFrom);
  const resolvedDateTo = dateTo ?? defaults.dateTo;
  try {
    const { sortedKeys, groups, total, noId } = await listGroupedPickupPending(resolvedDateFrom, resolvedDateTo, selectedOrderNames ? new Set(selectedOrderNames) : undefined);
    return {
      ok: true,
      total,
      products: sortedKeys.map((key) => ({ name: groups.get(key)![0].product, count: groups.get(key)!.length })),
      noId,
    };
  } catch (err) {
    return { ok: false, total: 0, products: [], noId: [], error: err instanceof Error ? err.message : String(err) };
  }
}

// Rewritten 2026-08-25: bulk label generation now uses the SAME webparex
// mode:"p1" A4 label-cum-invoice as the single-order Label action, instead
// of the old v1 get-order-label thermal PNG loop. Confirmed live that
// webparex's /customer/order/label accepts a COMMA-JOINED multi-id "ids"
// list and returns ONE multi-page PDF, pages in the same order the ids were
// given — so bulk needs only a few panel calls, not a per-order loop. This
// is why the old V1_LABEL_CONCURRENCY/fetchV1Label/mapWithConcurrency
// machinery is gone entirely — there's no per-order fan-out left to bound.
//
// Chunk size is a CONFIRMED hard cap, not a guess: binary-searched live on
// 18 real orders — 4 and 5 ids per call both returned a real file_url; 6, 9,
// and all 18 came back {"result":"1","message":"Success","download":false,
// "file_url":""} every time (including on retry after a delay, so it's not
// an async "not ready yet" — genuinely rejects anything above 5). This
// matches an old undocumented note elsewhere in this codebase about a
// "5-id cap" on a webparex bulk endpoint — same limit, now confirmed for
// this endpoint specifically.
const LABEL_BATCH_CHUNK_SIZE = 5;
const LABEL_BATCH_DELAY_MS = 300;

export type PrintLabelsProgress = (done: number, total: number) => void;

export interface PrintLabelsResult {
  ok: boolean;
  total: number; // pick-list order count — the number the PDF is reconciled against
  labelCount: number; // real label pages actually copied into the assembled PDF
  products: { name: string; count: number }[];
  noId: { order: string | null; reason: string }[]; // no AWB yet — see listGroupedPickupPending
  failed: { order: string | null; reason: string }[]; // label-batch call/fetch failures, or pages webparex didn't return
  succeeded: { order: string | null; awb: string | null }[]; // exactly which orders got a real label page — the ONLY thing the caller may mark labelPrintedAt for
  sequence?: string; // e.g. "Classic Hematite ×8, then Guardian Cross ×10"
  pdfBytes?: Uint8Array;
  error?: string;
}

function pageImageHash(page: PDFPage): string | null {
  const xobjects = page.node.Resources()?.lookup(PDFName.of("XObject"));
  if (!(xobjects instanceof PDFDict)) return null;
  const hash = createHash("sha256");
  let found = false;
  for (const [, ref] of xobjects.entries()) {
    const obj = page.doc.context.lookup(ref);
    if (obj instanceof PDFRawStream) { hash.update(obj.contents); found = true; }
  }
  return found ? hash.digest("hex") : null;
}

// Fetches one order's label on its own. Returns null when its page was
// stored in pageByAwb, else the reason it could not be.
async function fetchSingleLabelPage(order: PrintLabelOrder, pageByAwb: Map<string, PDFPage>, imageHashes: Map<string, string>): Promise<string | null> {
  if (!order.awb) return "no AWB";
  try {
    const result = await getOrderLabelInvoiceBatch([order.id]);
    if (!result.ok || !result.url) return result.message || "label generation failed";
    const pdfRes = await fetch(result.url);
    const buf = Buffer.from(await pdfRes.arrayBuffer());
    const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-";
    if (!pdfRes.ok || !isPdf) return `label PDF fetch returned ${pdfRes.ok ? "a non-PDF payload" : `HTTP ${pdfRes.status}`}`;
    const doc = await PDFDocument.load(buf);
    if (doc.getPageCount() !== 1) return `single-order label PDF had ${doc.getPageCount()} pages, expected 1`;
    const page = doc.getPage(0);
    const text = extractPageText(doc, page);
    if (!text.includes(order.awb)) {
      if (!isImageOnlyPage(text)) return "returned page does not show this order's AWB";
      // An image page can't be checked against the AWB. Webparex reused the
      // same S3 file name for back-to-back label calls in the 2026-10-08
      // test, so refuse a page byte-identical to one already taken for
      // another order rather than risk printing it twice.
      const hash = pageImageHash(page);
      const prev = hash ? imageHashes.get(hash) : undefined;
      if (!hash) return "image-only label page has no readable image";
      if (prev && prev !== order.awb) return `returned image label is identical to the one for AWB ${prev}`;
      imageHashes.set(hash, order.awb);
    }
    pageByAwb.set(order.awb, page);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export async function generateGroupedThermalPdf({
  store,
  dateFrom,
  dateTo,
  selectedOrderNames,
  onProgress,
}: {
  store: StoreId;
  dateFrom?: string;
  dateTo?: string;
  selectedOrderNames?: string[];
  onProgress?: PrintLabelsProgress;
}): Promise<PrintLabelsResult> {
  const defaults = defaultDateRange();
  const resolvedDateFrom = floorDateFrom(dateFrom);
  const resolvedDateTo = dateTo ?? defaults.dateTo;

  try {
    const { sortedKeys, groups, total, noId } = await listGroupedPickupPending(resolvedDateFrom, resolvedDateTo, selectedOrderNames ? new Set(selectedOrderNames) : undefined);
    if (total === 0) {
      return { ok: true, total: 0, labelCount: 0, products: [], noId, failed: [], succeeded: [] };
    }

    // Flatten in the exact grouped-by-product order the PDF pages must
    // follow — chunking below slices this flat list, so page order across
    // chunk boundaries still matches the product grouping.
    const flatOrders: PrintLabelOrder[] = [];
    for (const key of sortedKeys) flatOrders.push(...groups.get(key)!);

    const failed: { order: string | null; reason: string }[] = [];
    // awb -> its actual returned page, established by content match, never
    // by chunk position. Filled during the fetch phase below; consumed only
    // in the assembly phase further down, once every chunk has resolved —
    // this separation is the fix: nothing gets added to finalDoc until the
    // full, verified page set is known, so no chunk's fetch timing or
    // webparex's own internal page ordering can put a page out of sequence.
    const pageByAwb = new Map<string, PDFPage>();
    const retryAlone: PrintLabelOrder[] = [];
    let done = 0;

    for (let i = 0; i < flatOrders.length; i += LABEL_BATCH_CHUNK_SIZE) {
      const chunk = flatOrders.slice(i, i + LABEL_BATCH_CHUNK_SIZE);
      try {
        const result = await getOrderLabelInvoiceBatch(chunk.map((o) => o.id));
        if (!result.ok || !result.url) {
          const reason = result.message || "label batch generation failed";
          console.warn(`[print-labels] label batch failed for ${chunk.length} order(s): ${reason}`);
          for (const o of chunk) failed.push({ order: o.order, reason });
        } else {
          const pdfRes = await fetch(result.url);
          const buf = Buffer.from(await pdfRes.arrayBuffer());
          const isPdf = buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-";
          if (!pdfRes.ok || !isPdf) {
            const reason = `chunk PDF fetch returned ${pdfRes.ok ? "a non-PDF payload" : `HTTP ${pdfRes.status}`}`;
            console.warn(`[print-labels] ${reason} for ${chunk.length} order(s)`);
            for (const o of chunk) failed.push({ order: o.order, reason });
          } else {
            const chunkDoc = await PDFDocument.load(buf);
            // webparex's batch endpoint does NOT reliably return pages in
            // submitted-id order (confirmed live 2026-08-30 by decoding
            // page content: a deliberately out-of-order, boundary-crossing
            // submission came back re-sorted by its own order-ref, not by
            // submission order) — so match every page to its order by its
            // own AWB text rather than trusting position j.
            const { matched, unmatchedOrders } = matchChunkPagesToOrders(chunkDoc, chunk);
            for (const [awb, page] of matched) pageByAwb.set(awb, page);
            // Unmatched usually means an image-only label (no AWB text, see
            // isImageOnlyPage) — retried alone below, where the identity is
            // certain because only that one id was asked for.
            retryAlone.push(...unmatchedOrders);
          }
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        for (const o of chunk) failed.push({ order: o.order, reason });
      }
      done += chunk.length;
      onProgress?.(done, flatOrders.length);
      if (i + LABEL_BATCH_CHUNK_SIZE < flatOrders.length) {
        await new Promise((r) => setTimeout(r, LABEL_BATCH_DELAY_MS));
      }
    }

    // Single-id retry for orders whose page could not be matched by AWB
    // text. Accepted only when the PDF has exactly one page that either
    // shows this AWB or is an image-only label; anything else stays failed.
    const imageHashes = new Map<string, string>(); // image page hash -> AWB it was taken for
    for (const o of retryAlone) {
      const reason = await fetchSingleLabelPage(o, pageByAwb, imageHashes);
      if (reason) {
        console.error(`[print-labels] no label page for order ${o.order} (awb ${o.awb}) after single-order retry: ${reason}`);
        failed.push({ order: o.order, reason: `${reason} — verify in the panel.` });
      } else {
        console.log(`[print-labels] order ${o.order} (awb ${o.awb}) label taken from single-order retry`);
      }
      await new Promise((r) => setTimeout(r, LABEL_BATCH_DELAY_MS));
    }

    // Assembly — only now, with every chunk's fetch fully resolved and
    // every returned page's real identity verified, do we walk the
    // deterministic product-grouped flatOrders list and build the PDF. Page
    // order in the output is therefore driven entirely by flatOrders (the
    // grouping/sort computed above), never by fetch or webparex response
    // order.
    const finalDoc = await PDFDocument.create();
    const countPerProduct = new Map<string, number>();
    const succeeded: { order: string | null; awb: string | null }[] = [];
    const succeededCouriers: (string | null)[] = [];
    for (const order of flatOrders) {
      const page = order.awb ? pageByAwb.get(order.awb) : undefined;
      if (!page) continue; // already recorded in `failed` above
      await addThermalLabelPage(finalDoc, page);
      succeeded.push({ order: order.order, awb: order.awb });
      succeededCouriers.push(order.courier);
      countPerProduct.set(order.product, (countPerProduct.get(order.product) ?? 0) + 1);
    }

    const sequence = sortedKeys
      .map((key) => `${groups.get(key)![0].product} ×${countPerProduct.get(groups.get(key)![0].product) ?? 0}`)
      .filter((s) => !s.endsWith(" ×0"))
      .join(", then ");

    const labelCount = finalDoc.getPageCount();
    if (labelCount !== succeeded.length || labelCount + noId.length + failed.length !== total) {
      // Belt-and-suspenders tripwire — guarantees the count is never
      // silently wrong, surfaces as an explicit failed-list entry so the
      // frontend's "N missing" banner still fires instead of staying quiet.
      const accounted = labelCount + noId.length + failed.length;
      console.error(`[print-labels] UNRECONCILED COUNT: ${labelCount} labels + ${noId.length} noId + ${failed.length} failed = ${accounted}, expected ${total}`);
      failed.push({ order: null, reason: `Unreconciled count mismatch: ${accounted} accounted for vs ${total} pick-list orders — some order's outcome could not be determined. Check server logs.` });
    }

    // Option A — append the pick list as the LAST page(s) of this SAME PDF
    // (one combined download), instead of a separate .xlsx export. Driven
    // by the identical orderSequence flatOrders was already built from, so
    // the pick list's item order matches the labels' — same product
    // grouping, same tiebreak. A failure here degrades to label-only output
    // (still correct and usable) rather than losing the whole print run.
    try {
      const orderSequence = flatOrders.map((o) => o.order).filter((n): n is string => Boolean(n));
      const pickList = await buildPickListGrouped({ store, orderSequence });
      if (pickList.ok) {
        // Courier counts cover only orders whose label is in this PDF.
        await renderPickListPdfPages(finalDoc, pickList, requireStoreInfo(store).name, countByCourier(succeededCouriers));
      } else {
        console.error(`[print-labels] pick-list build failed, PDF will have labels only: ${pickList.error}`);
      }
    } catch (err) {
      console.error(`[print-labels] pick-list append failed, PDF will have labels only: ${err instanceof Error ? err.message : err}`);
    }

    const pdfBytes = await finalDoc.save();
    return {
      ok: true,
      total,
      labelCount,
      products: sortedKeys.map((key) => ({ name: groups.get(key)![0].product, count: countPerProduct.get(groups.get(key)![0].product) ?? 0 })),
      noId,
      failed,
      succeeded,
      sequence,
      pdfBytes,
    };
  } catch (err) {
    return { ok: false, total: 0, labelCount: 0, products: [], noId: [], failed: [], succeeded: [], error: err instanceof Error ? err.message : String(err) };
  }
}
