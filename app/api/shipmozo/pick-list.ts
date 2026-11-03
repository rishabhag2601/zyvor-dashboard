// Pick List (Excel) export — same pickup-pending order set as Print Labels
// (webparex /customer/orders, PICKUP_PENDING filter), but the per-order item
// breakdown comes from OUR local Order.lineItems (title+quantity), not
// webparex's row — its product_name/product_qty is a flattened
// representative field, not reliably one row per line item for multi-product
// orders (confirmed live 2026-08-18: 49/49 pickup-pending rows were already
// 1-row-per-order with no duplicates, so ref_order_id alone is a safe unique
// key for the order set; the ITEM detail per order still needs the local
// join for correctness on true multi-item orders).
import { orderNumberOf } from "@/lib/orderName";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { getDb } from "../../../lib/db";
import type { StoreId } from "../../../lib/stores";
import { getWebparexToken, defaultDateRange, floorDateFrom } from "./webparex-client";
import { fetchAllPickupPendingRows } from "./print-labels";
import { THERMAL_PAGE_WIDTH_PT, THERMAL_PAGE_HEIGHT_PT } from "../../../lib/labelSize";

export interface PickListSection1Row {
  itemName: string;
  orderIds: string[]; // e.g. ["1","3","4","5","8"] — # stripped, matches the task's example format
  totalQuantity: number; // = orderIds.length, one unit per single-piece order
}

export interface PickListSection2Row {
  orderId: string;
  itemNames: string[]; // one entry per unit — a qty-2 item appears twice
  totalQuantity: number;
}

export interface PickListResult {
  ok: boolean;
  section1: PickListSection1Row[];
  section2: PickListSection2Row[];
  totalOrders: number; // orders actually classified (excludes any with no local line-item match)
  missingLocalData: string[]; // pickup-pending orders with no local Order row — excluded, reported not silently dropped
  totalUnitsSection1: number;
  totalUnitsSection2: number;
  error?: string;
}

function parseLineItems(raw: string): { title: string; quantity: number }[] {
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return arr.map((li) => ({ title: String(li.title ?? "Item").trim(), quantity: Math.max(1, Number(li.quantity ?? 1)) }));
  } catch {
    return [];
  }
}

export async function buildPickList({ store, dateFrom, dateTo, selectedOrderNames, orderSequence }: { store: StoreId; dateFrom?: string; dateTo?: string; selectedOrderNames?: string[]; orderSequence?: string[] }): Promise<PickListResult> {
  const empty = { section1: [], section2: [], totalOrders: 0, missingLocalData: [], totalUnitsSection1: 0, totalUnitsSection2: 0 };
  const defaults = defaultDateRange();
  const resolvedDateFrom = floorDateFrom(dateFrom);
  const resolvedDateTo = dateTo ?? defaults.dateTo;

  try {
    const token = await getWebparexToken();
    const { rows: allRows } = await fetchAllPickupPendingRows(resolvedDateFrom, resolvedDateTo, token);
    const selSet = selectedOrderNames ? new Set(selectedOrderNames) : undefined;
    const rows = selSet ? allRows.filter((r) => r.ref_order_id && selSet.has(r.ref_order_id)) : allRows;
    const orderNames = [...new Set(rows.map((r) => r.ref_order_id).filter((n): n is string => Boolean(n)))];
    if (orderNames.length === 0) return { ok: true, ...empty };

    const db = getDb(store);
    const orders = await db.order.findMany({ where: { name: { in: orderNames } }, select: { name: true, lineItems: true } });
    const lineItemsByName = new Map(orders.map((o) => [o.name, parseLineItems(o.lineItems)]));

    const section1Orders = new Map<string, string[]>(); // normalized item key -> order numbers
    const section1Display = new Map<string, string>(); // normalized item key -> display name
    const section2: PickListSection2Row[] = [];
    const missingLocalData: string[] = [];
    let totalUnitsSection1 = 0;
    let totalUnitsSection2 = 0;

    for (const name of orderNames) {
      const items = lineItemsByName.get(name);
      if (!items || items.length === 0) { missingLocalData.push(name); continue; }
      const orderNum = orderNumberOf(name);
      const totalUnits = items.reduce((sum, li) => sum + li.quantity, 0);

      // Section 1 rule, exactly: one product AND quantity 1. Anything else — 2+
      // of one product, or 2+ different products — is Section 2.
      if (items.length === 1 && items[0].quantity === 1) {
        const item = items[0];
        const key = item.title.toLowerCase();
        if (!section1Display.has(key)) section1Display.set(key, item.title);
        if (!section1Orders.has(key)) section1Orders.set(key, []);
        section1Orders.get(key)!.push(orderNum);
        totalUnitsSection1 += 1;
      } else {
        const itemNames: string[] = [];
        for (const li of items) for (let i = 0; i < li.quantity; i++) itemNames.push(li.title);
        section2.push({ orderId: orderNum, itemNames, totalQuantity: totalUnits });
        totalUnitsSection2 += totalUnits;
      }
    }

    // When a print sequence is given (the same product-grouped flatOrders
    // order the labels were assembled in — see print-labels.ts), the pick
    // list must walk orders in that exact same sequence so it lines up with
    // the label pages it's appended after. Falls back to plain numeric
    // order-id sort when no sequence is supplied (e.g. the standalone
    // GET route, unfiltered/no label run behind it).
    const seqIndex = new Map<string, number>();
    (orderSequence ?? []).forEach((ref, i) => seqIndex.set(orderNumberOf(ref), i));
    const orderRank = (orderNum: string): number => seqIndex.get(orderNum) ?? (seqIndex.size > 0 ? Number.MAX_SAFE_INTEGER : Number(orderNum));

    const section1: PickListSection1Row[] = [...section1Orders.keys()]
      .sort((a, b) => {
        const ranksA = section1Orders.get(a)!.map(orderRank);
        const ranksB = section1Orders.get(b)!.map(orderRank);
        const diff = Math.min(...ranksA) - Math.min(...ranksB);
        return diff !== 0 ? diff : section1Display.get(a)!.localeCompare(section1Display.get(b)!);
      })
      .map((key) => ({
        itemName: section1Display.get(key)!,
        orderIds: section1Orders.get(key)!.sort((a, b) => orderRank(a) - orderRank(b) || Number(a) - Number(b)),
        totalQuantity: section1Orders.get(key)!.length,
      }));

    section2.sort((a, b) => orderRank(a.orderId) - orderRank(b.orderId) || Number(a.orderId) - Number(b.orderId));

    return {
      ok: true,
      section1,
      section2,
      totalOrders: orderNames.length - missingLocalData.length,
      missingLocalData,
      totalUnitsSection1,
      totalUnitsSection2,
    };
  } catch (err) {
    return { ok: false, ...empty, error: err instanceof Error ? err.message : String(err) };
  }
}

// Grouped pick-list model for the combined-PDF table (renderPickListPdfPages
// below) — one row PER ITEM for single-item orders: the order IDs that
// contain it, comma-listed, and the summed quantity across those orders.
// Multi-item orders go to multiItemOrders, one entry per order. Replaces the
// 2026-08-30 flat one-row-per-order-item model with this table-friendly
// shape per the same day's follow-up request. Deliberately separate from
// PickListResult/buildPickList above, which stays as-is for the standalone
// .xlsx export (buildPickListWorkbook) — not part of this, still
// section-based.
export interface PickListGroupedRow {
  itemName: string;
  orderIds: string[]; // # stripped, in label-sequence order
  quantity: number; // sum of this item's line-item quantity across those orders
}

// One multi-item order (2+ products, or 2+ units of one product): listed on
// its own with every item, so the packer packs them into one parcel.
export interface PickListMultiItemOrder {
  orderId: string; // # stripped
  items: { itemName: string; quantity: number }[];
  totalQuantity: number;
}

export interface PickListGroupedResult {
  ok: boolean;
  rows: PickListGroupedRow[]; // Section A: single-item orders only (one product, qty 1)
  multiItemOrders: PickListMultiItemOrder[]; // Section B, in label-sequence order
  missingLocalData: string[]; // orders in orderSequence with no local line-item match — excluded, reported not silently dropped
  error?: string;
}

// orderSequence is print-labels.ts's flatOrders order (ref_order_ids, e.g.
// "#1940") — the SAME product-grouped sequence the labels were assembled
// in. Each item-group's row position is ranked by the EARLIEST label
// position among its orders (not a fresh alpha-sort), so the pick list
// walks items in the same order the labels print in even though the two
// systems' item-grouping keys differ (webparex product_name for the
// labels vs. local Shopify line-item title here — confirmed live these can
// literally differ in punctuation for the same physical item, so matching
// by string equality isn't an option; matching by label sequence position
// is). No webparex call needed here — just a local DB lookup keyed off the
// sequence the caller already has.
export async function buildPickListGrouped({ store, orderSequence }: { store: StoreId; orderSequence: string[] }): Promise<PickListGroupedResult> {
  try {
    const names = [...new Set(orderSequence)];
    if (names.length === 0) return { ok: true, rows: [], multiItemOrders: [], missingLocalData: [] };

    const db = getDb(store);
    const orders = await db.order.findMany({ where: { name: { in: names } }, select: { name: true, lineItems: true } });
    const lineItemsByName = new Map(orders.map((o) => [o.name, parseLineItems(o.lineItems)]));

    const seqIndex = new Map<string, number>();
    orderSequence.forEach((ref, i) => seqIndex.set(orderNumberOf(ref), i));

    const groups = new Map<string, { display: string; orderIds: Set<string>; quantity: number; minRank: number }>();
    const multiItemOrders: PickListMultiItemOrder[] = [];
    const missingLocalData: string[] = [];

    for (const name of names) {
      const items = lineItemsByName.get(name);
      if (!items || items.length === 0) { missingLocalData.push(name); continue; }
      const orderId = orderNumberOf(name);
      const rank = seqIndex.get(orderId) ?? Number.MAX_SAFE_INTEGER;
      // Classify the ORDER first (same rule as buildPickList's Section 1):
      // only one product at quantity 1 goes into the item groups. Grouping
      // every line item by title put each item of a multi-item order into a
      // different group (#3834's bracelet and necklace, 2026-10-05).
      if (items.length !== 1 || items[0].quantity !== 1) {
        multiItemOrders.push({
          orderId,
          items: items.map((li) => ({ itemName: li.title, quantity: li.quantity })),
          totalQuantity: items.reduce((sum, li) => sum + li.quantity, 0),
        });
        continue;
      }
      const li = items[0];
      const key = li.title.toLowerCase();
      if (!groups.has(key)) groups.set(key, { display: li.title, orderIds: new Set(), quantity: 0, minRank: Number.MAX_SAFE_INTEGER });
      const g = groups.get(key)!;
      g.orderIds.add(orderId);
      g.quantity += li.quantity;
      g.minRank = Math.min(g.minRank, rank);
    }

    const rank = (orderId: string) => seqIndex.get(orderId) ?? Number.MAX_SAFE_INTEGER;
    const rows: PickListGroupedRow[] = [...groups.values()]
      .sort((a, b) => a.minRank - b.minRank || a.display.localeCompare(b.display))
      .map((g) => ({
        itemName: g.display,
        orderIds: [...g.orderIds].sort((a, b) => rank(a) - rank(b) || Number(a) - Number(b)),
        quantity: g.quantity,
      }));

    multiItemOrders.sort((a, b) => rank(a.orderId) - rank(b.orderId) || Number(a.orderId) - Number(b.orderId));

    return { ok: true, rows, multiItemOrders, missingLocalData };
  } catch (err) {
    return { ok: false, rows: [], multiItemOrders: [], missingLocalData: [], error: err instanceof Error ? err.message : String(err) };
  }
}

/* ─────────────────────────── .xlsx generation ─────────────────────────── */

const HEADER_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F2937" } };
const HEADER_FONT: Partial<ExcelJS.Font> = { bold: true, color: { argb: "FFFFFFFF" } };
const SECTION_FILL: ExcelJS.Fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF4F46E5" } };
const SECTION_FONT: Partial<ExcelJS.Font> = { bold: true, size: 13, color: { argb: "FFFFFFFF" } };

// Row auto-fit is unreliable with wrapped text (confirmed live 2026-08-18 —
// order #2104's 2-line cell still clipped its 2nd line at a computed 34pt).
// Two-part fix: (1) size the Item Names column to the longest item name
// actually in THIS export, so a name essentially never wraps on its own —
// removing the biggest source of under-estimated height — and (2) use a
// more generous per-line height (18pt, not 15) with real padding, since
// Excel/LibreOffice's actual wrapped-line rendering runs taller than the
// nominal single-line row height.
// Generous on purpose — a prior 15pt/line + 4pt padding pass (34pt for a
// real 2-line row) still clipped the 2nd line live, so this errs well past
// the nominal single-line height rather than cutting it close again.
const LINE_HEIGHT_PT = 20;
const ROW_PADDING_PT = 10;
const MIN_ITEM_COL_WIDTH = 45;
const MAX_ITEM_COL_WIDTH = 100; // cap so an extreme outlier name doesn't blow out print width
// Fixed, not content-driven like the item column — a comma-separated ID list
// (Section 1) is EXPECTED to wrap onto several lines for a 20-30 order item;
// widening the column to avoid wrapping at all would push Item Name off a
// printable page width instead. Wrapping + tall rows is the correct trade,
// not a fallback.
const ORDER_IDS_COL_WIDTH = 42;

function estimateWrappedLines(text: string, colWidthChars: number): number {
  return Math.max(1, Math.ceil(text.length / colWidthChars));
}

export async function buildPickListWorkbook(result: PickListResult, brandLabel: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Towish Dashboard";
  wb.created = new Date();
  const ws = wb.addWorksheet("Pick List");

  // Longest item name across BOTH sections (column B is shared) sizes the
  // column so names fit on one line — the height formula below then only
  // has to account for the explicit "\n" per-unit breaks, not hidden
  // self-wrapping on top of them.
  const allNameLengths = [
    ...result.section1.map((r) => r.itemName.length),
    ...result.section2.flatMap((r) => r.itemNames.map((n) => n.length)),
  ];
  const longestName = allNameLengths.length ? Math.max(...allNameLengths) : MIN_ITEM_COL_WIDTH;
  const itemColWidth = Math.min(MAX_ITEM_COL_WIDTH, Math.max(MIN_ITEM_COL_WIDTH, longestName + 3));

  ws.columns = [{ width: ORDER_IDS_COL_WIDTH }, { width: itemColWidth }, { width: 18 }];
  // fitToWidth so the wide Item Names column never gets cut off across
  // printed pages; fitToHeight:0 lets rows span as many pages tall as
  // needed rather than squashing the expanded multi-line rows.
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 } };

  const titleRow = ws.addRow([`Pick List — ${brandLabel}`]);
  titleRow.font = { bold: true, size: 15 };
  ws.mergeCells(titleRow.number, 1, titleRow.number, 3);
  ws.addRow([`Generated ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} — ${result.totalOrders} pickup-pending orders`]);
  ws.addRow([]);

  const s1Title = ws.addRow(["Section 1 — Single-Piece Orders (1 product × qty 1), aggregated per item"]);
  s1Title.font = SECTION_FONT;
  s1Title.eachCell((c) => { c.fill = SECTION_FILL; });
  ws.mergeCells(s1Title.number, 1, s1Title.number, 3);

  const s1Header = ws.addRow(["Order IDs", "Item Name", "Total Quantity"]);
  s1Header.eachCell((c) => { c.font = HEADER_FONT; c.fill = HEADER_FILL; });

  // Order IDs list can run long (Guardian Cross: 31 IDs) — wrap + explicit
  // row height, same guarantee as Section 2's item names, not left to
  // auto-fit. Row height covers whichever column needs more lines: the
  // wrapped ID list (col A) or the item name (col B, normally 1 line since
  // itemColWidth is already sized to the longest name, but wrapText is on
  // here too as a safety net per the "nothing clipped anywhere" rule).
  for (const row of result.section1) {
    const idsText = row.orderIds.join(", ");
    const dataRow = ws.addRow([idsText, row.itemName, row.totalQuantity]);
    dataRow.getCell(1).alignment = { wrapText: true, vertical: "top" };
    dataRow.getCell(2).alignment = { wrapText: true, vertical: "top" };
    dataRow.getCell(3).alignment = { vertical: "top" };
    const linesA = estimateWrappedLines(idsText, ORDER_IDS_COL_WIDTH);
    const linesB = estimateWrappedLines(row.itemName, itemColWidth);
    dataRow.height = Math.max(linesA, linesB) * LINE_HEIGHT_PT + ROW_PADDING_PT;
  }
  if (result.section1.length === 0) ws.addRow(["(none)"]);
  const s1TotalRow = ws.addRow(["", "Section 1 total units", result.totalUnitsSection1]);
  s1TotalRow.font = { italic: true };

  // Labeled gap — a plain blank row reads as a mistake in a printed pick
  // list; this makes the section boundary unambiguous.
  ws.addRow([]);
  const gapRow = ws.addRow(["— Section 2 below —"]);
  gapRow.font = { italic: true, color: { argb: "FF6B7280" } };
  ws.mergeCells(gapRow.number, 1, gapRow.number, 3);
  ws.addRow([]);

  const s2Title = ws.addRow(["Section 2 — Multi-Unit Orders (2+ total units), one row per order"]);
  s2Title.font = SECTION_FONT;
  s2Title.eachCell((c) => { c.fill = SECTION_FILL; });
  ws.mergeCells(s2Title.number, 1, s2Title.number, 3);

  const s2Header = ws.addRow(["Order ID", "Item Names", "Total Quantity"]);
  s2Header.eachCell((c) => { c.font = HEADER_FONT; c.fill = HEADER_FILL; });

  // Item names on separate lines within the cell (not comma-separated) so
  // every unit is visible when printed — in-cell "\n" + wrapText, explicit
  // customHeight per row (never left to auto-fit). Height accounts for BOTH
  // the explicit per-unit line breaks and any long item name wrapping onto
  // extra visual lines — the column above is already sized to the longest
  // real name so that second case should be rare, but the estimate stays as
  // a safety net rather than assuming it never happens.
  for (const row of result.section2) {
    const dataRow = ws.addRow([row.orderId, row.itemNames.join("\n"), row.totalQuantity]);
    dataRow.getCell(2).alignment = { wrapText: true, vertical: "top" };
    dataRow.getCell(1).alignment = { vertical: "top" };
    dataRow.getCell(3).alignment = { vertical: "top" };
    const visualLines = row.itemNames.reduce((sum, name) => sum + estimateWrappedLines(name, itemColWidth), 0);
    dataRow.height = visualLines * LINE_HEIGHT_PT + ROW_PADDING_PT;
  }
  if (result.section2.length === 0) ws.addRow(["(none)"]);
  const s2TotalRow = ws.addRow(["", "Section 2 total units", result.totalUnitsSection2]);
  s2TotalRow.font = { italic: true };

  const grandTotalRow = ws.addRow(["", "Grand total units (both sections)", result.totalUnitsSection1 + result.totalUnitsSection2]);
  grandTotalRow.font = { bold: true };

  if (result.missingLocalData.length > 0) {
    ws.addRow([]);
    const warnRow = ws.addRow([`Skipped ${result.missingLocalData.length} pickup-pending order(s) — no local order data: ${result.missingLocalData.join(", ")}`]);
    warnRow.font = { italic: true, color: { argb: "FFB91C1C" } };
    ws.mergeCells(warnRow.number, 1, warnRow.number, 3);
  }

  // Print area covers everything actually written — with fitToWidth:1 above,
  // this keeps the whole sheet (including the expanded multi-line Section 2
  // rows) on one page width, however many pages tall it needs to be.
  ws.pageSetup.printArea = `A1:C${ws.lastRow?.number ?? 1}`;

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

/* ───────────────────── PDF page rendering (Option A) ─────────────────────
 * Appends the pick list as the LAST page(s) of the combined label PDF
 * (print-labels.ts's finalDoc, passed in as destDoc — already holding every
 * label page in the correct product-grouped sequence) instead of a separate
 * .xlsx download. Three sections of bordered 3-column tables: A. single-item
 * orders, one row per item (Order IDs | Item Name | Qty); B. multi-item
 * orders, one row per order with all its items (Order ID | Items | Qty);
 * C. shipments per courier (2026-10-05: before this, multi-item orders were
 * split across the item rows of section A).
 *
 * Page size is THE SAME 100×150mm (288×432pt) thermal size the labels use
 * (imported from labelSize.ts, single source of truth — never a second,
 * independently-chosen size) so the combined PDF is uniform throughout.
 * There's no PDF table primitive in pdf-lib, so each cell is a stroked
 * rectangle drawn per row (grid lines are just adjacent cell borders), and
 * row height is computed from the taller of the two wrapped columns —
 * because a 432pt-tall page holds far fewer rows than a full page, content
 * routinely spans multiple label-size pages; ensureSpace/newPage below is
 * what drives that pagination, redrawing the header row on every new page.
 */
const PDF_PAGE_WIDTH = THERMAL_PAGE_WIDTH_PT;
const PDF_PAGE_HEIGHT = THERMAL_PAGE_HEIGHT_PT;
const PDF_MARGIN = 10;
const PDF_CONTENT_WIDTH = PDF_PAGE_WIDTH - PDF_MARGIN * 2;
const PDF_BODY_SIZE = 7;
const PDF_HEADER_SIZE = 7.5;
const PDF_LINE_HEIGHT = 9;
const PDF_CELL_PAD = 3;
const PDF_META_SIZE = 6;
// Qty is always 1-3 digits, so it gets a fixed narrow column; Item Name
// gets slightly more room than Order IDs since real product names run
// long ("Guardian Cross Wooden - Matte Black Bead Bracelet for Men"), but
// both wrap — only Order IDs is REQUIRED to by the spec, Item Name wraps
// too as the same safety net rather than overflowing the page width.
const COL_QTY_W = 24;
const COL_ITEM_W = 130;
const COL_ORDERS_W = PDF_CONTENT_WIDTH - COL_QTY_W - COL_ITEM_W;
const COL_ORDERS_X = PDF_MARGIN;
const COL_ITEM_X = COL_ORDERS_X + COL_ORDERS_W;
const COL_QTY_X = COL_ITEM_X + COL_ITEM_W;

function wrapPdfText(font: PDFFont, text: string, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (current && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      lines.push(current);
      current = word;
    } else {
      current = candidate;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Courier summary under the pick list: shipments per courier company, so
// the pickup handover can be checked per courier. Grouped by the first word
// of the panel's courier service name ("BlueDart Air-Prime 0.5 Kg" and
// "Bluedart Surface Prime 0.5KG" both count as BlueDart), case-insensitive.
// Orders with no courier on the panel row count as "Unknown", never dropped.
export interface CourierCount {
  courier: string;
  count: number;
}

export function countByCourier(couriers: (string | null)[]): CourierCount[] {
  const groups = new Map<string, CourierCount>();
  for (const raw of couriers) {
    const first = (raw ?? "").trim().split(/\s+/)[0] ?? "";
    const key = first.toLowerCase() || "unknown";
    if (!groups.has(key)) groups.set(key, { courier: first || "Unknown", count: 0 });
    groups.get(key)!.count += 1;
  }
  return [...groups.values()].sort((a, b) => b.count - a.count || a.courier.localeCompare(b.courier));
}

export async function renderPickListPdfPages(destDoc: PDFDocument, result: PickListGroupedResult, brandLabel: string, courierCounts: CourierCount[] = []): Promise<void> {
  void brandLabel; // no title in the table-only layout — kept as a param for call-site compatibility
  const font = await destDoc.embedFont(StandardFonts.Helvetica);
  const bold = await destDoc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.1, 0.1, 0.15);
  const grid = rgb(0.55, 0.55, 0.6);
  const headerFill = rgb(0.9, 0.9, 0.93);
  const warn = rgb(0.73, 0.11, 0.11);

  let page = destDoc.addPage([PDF_PAGE_WIDTH, PDF_PAGE_HEIGHT]);
  let y = PDF_PAGE_HEIGHT - PDF_MARGIN;

  // One bordered row: 3 cells with grid lines, wrapped text top-aligned in
  // each. `ensureSpace` reserves the WHOLE row's height up front so a page
  // break only ever falls between rows, never mid-cell.
  const drawTableRow = (ordersText: string, itemText: string, qtyText: string, opts: { header?: boolean } = {}) => {
    const size = opts.header ? PDF_HEADER_SIZE : PDF_BODY_SIZE;
    const f = opts.header ? bold : font;
    const ordersLines = wrapPdfText(f, ordersText, size, COL_ORDERS_W - PDF_CELL_PAD * 2);
    // "\n" in itemText = one line per item (Section B lists each item of the order).
    const itemLines = itemText.split("\n").flatMap((part) => wrapPdfText(f, part, size, COL_ITEM_W - PDF_CELL_PAD * 2));
    const qtyLines = wrapPdfText(f, qtyText, size, COL_QTY_W - PDF_CELL_PAD * 2);
    const rowHeight = Math.max(ordersLines.length, itemLines.length, qtyLines.length, 1) * PDF_LINE_HEIGHT + PDF_CELL_PAD * 2;

    ensureSpace(rowHeight);
    const topY = y;
    const bottomY = topY - rowHeight;

    const cells: [number, number, string[]][] = [[COL_ORDERS_X, COL_ORDERS_W, ordersLines], [COL_ITEM_X, COL_ITEM_W, itemLines], [COL_QTY_X, COL_QTY_W, qtyLines]];
    for (const [x, w, lines] of cells) {
      page.drawRectangle({ x, y: bottomY, width: w, height: rowHeight, borderWidth: 0.6, borderColor: grid, color: opts.header ? headerFill : undefined });
      lines.forEach((line, i) => page.drawText(line, { x: x + PDF_CELL_PAD, y: topY - PDF_CELL_PAD - size - i * PDF_LINE_HEIGHT, size, font: f, color: ink }));
    }
    y -= rowHeight;
  };

  // The header repeated on a continuation page belongs to whichever table
  // is being drawn (Section A or Section B).
  let headerCells: [string, string, string] = ["Order IDs", "Item Name", "Qty"];
  const drawHeaderRow = () => drawTableRow(...headerCells, { header: true });

  // newPage() redraws the header immediately so it's the first thing on
  // every continuation page, per the "repeat header on each page" spec.
  const newPage = () => {
    page = destDoc.addPage([PDF_PAGE_WIDTH, PDF_PAGE_HEIGHT]);
    y = PDF_PAGE_HEIGHT - PDF_MARGIN;
    drawHeaderRow();
  };
  const ensureSpace = (h: number) => { if (y - h < PDF_MARGIN) newPage(); };

  const drawSectionTitle = (title: string) => {
    const h = PDF_HEADER_SIZE + 6;
    if (y - h - (PDF_LINE_HEIGHT + PDF_CELL_PAD * 2) * 2 < PDF_MARGIN) {
      page = destDoc.addPage([PDF_PAGE_WIDTH, PDF_PAGE_HEIGHT]);
      y = PDF_PAGE_HEIGHT - PDF_MARGIN;
    }
    page.drawText(title, { x: PDF_MARGIN, y: y - PDF_HEADER_SIZE, size: PDF_HEADER_SIZE, font: bold, color: ink });
    y -= h;
  };

  drawSectionTitle("A. Single-item orders");
  drawHeaderRow();
  for (const row of result.rows) {
    drawTableRow(row.orderIds.join(", "), row.itemName, String(row.quantity));
  }
  if (result.rows.length === 0) drawTableRow("-", "(none)", "0");

  y -= 12;
  drawSectionTitle("B. Multi-item orders (pack all items together)");
  headerCells = ["Order ID", "Items", "Qty"];
  drawHeaderRow();
  for (const order of result.multiItemOrders) {
    const itemText = order.items.map((it) => (it.quantity > 1 ? `${it.quantity} x ${it.itemName}` : it.itemName)).join("\n");
    drawTableRow(order.orderId, itemText, String(order.totalQuantity));
  }
  if (result.multiItemOrders.length === 0) drawTableRow("-", "(none)", "0");

  if (result.missingLocalData.length > 0) {
    ensureSpace(PDF_META_SIZE + 4);
    page.drawText(`Skipped (no local order data): ${result.missingLocalData.join(", ")}`, { x: PDF_MARGIN, y: y - PDF_META_SIZE, size: PDF_META_SIZE, font, color: warn });
    y -= PDF_META_SIZE + 4;
  }

  if (courierCounts.length > 0) {
    // Own 2-column table (Courier | Shipments) plus a Total row. Page breaks
    // here start a fresh page without the item-table header.
    const COL_COUNT_W = 60;
    const COL_COURIER_W = PDF_CONTENT_WIDTH - COL_COUNT_W;
    const rowHeight = PDF_LINE_HEIGHT + PDF_CELL_PAD * 2;
    const fitOrNewPage = (h: number) => {
      if (y - h < PDF_MARGIN) {
        page = destDoc.addPage([PDF_PAGE_WIDTH, PDF_PAGE_HEIGHT]);
        y = PDF_PAGE_HEIGHT - PDF_MARGIN;
      }
    };
    const drawCourierRow = (courier: string, count: string, header: boolean) => {
      fitOrNewPage(rowHeight);
      const size = header ? PDF_HEADER_SIZE : PDF_BODY_SIZE;
      const f = header ? bold : font;
      const cells: [number, number, string][] = [[PDF_MARGIN, COL_COURIER_W, courier], [PDF_MARGIN + COL_COURIER_W, COL_COUNT_W, count]];
      for (const [x, w, text] of cells) {
        page.drawRectangle({ x, y: y - rowHeight, width: w, height: rowHeight, borderWidth: 0.6, borderColor: grid, color: header ? headerFill : undefined });
        page.drawText(text, { x: x + PDF_CELL_PAD, y: y - PDF_CELL_PAD - size, size, font: f, color: ink });
      }
      y -= rowHeight;
    };

    const gap = 12;
    fitOrNewPage(gap + rowHeight * 2);
    y -= gap;
    drawSectionTitle("C. Shipments by courier");
    drawCourierRow("Courier", "Shipments", true);
    for (const c of courierCounts) drawCourierRow(c.courier, String(c.count), false);
    drawCourierRow("Total", String(courierCounts.reduce((sum, c) => sum + c.count, 0)), true);
  }
}
