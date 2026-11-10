import { orderNumberOf } from "./orderName";
import { getDb, mainDb } from "@/lib/db";
import { fetchShopifyProducts, type ShopifyProduct } from "@/lib/shopify";
import { makeLineMatcher, getAICallCost, type ProductCostEntry } from "@/lib/costs";
import { TXN_FEE_RATE } from "@/lib/pnlDaily";
import { GST_RATE, PNL_GST_RATE_BY_BRAND, RTO_PACKAGING_COST } from "@/lib/constants";
import { toISTDate } from "@/lib/format";
import type { StoreId } from "@/lib/stores";
import { isPartialPaid } from "./paymentType";

// Diagnosis module (2026-10-22, owner request): everything about one product
// on one page, to decide whether to keep pushing it. Per order of the product:
// outcome (delivered / RTO / cancelled / still open), payment type, actual
// Shipmozo charges from the passbook, product + packaging cost, GST and
// transaction fee, packaging lost on RTOs, answered AI calls. Ad spend comes
// from the Meta ad sets mapped to the product (auto-matched by name, editable
// on the page, saved in Setting("{brand}:diagnosis_adsets")).
//
// Rules, kept close to the P&L page:
// - RTO = an "Order RTO amount Deducted" passbook row not fully refunded, or
//   Shipment.status "rto" (the passbook is the source of truth, the status
//   catches RTOs not charged yet).
// - Revenue = delivered orders only, at what the customer paid. For an order
//   with other products, the product's share is by line price when every line
//   has one, else by quantity. Shipping and AI calls are shared the same way.
// - GST = the brand's P&L GST rate on delivered revenue; transaction fee =
//   TXN_FEE_RATE on delivered revenue.
// - RTO: product comes back to stock, packaging (RTO_PACKAGING_COST) is lost.
// - Fixed costs (rent, salaries, apps) are not split by product.
// Orders are bucketed by order date; ad spend by spend date.

const DAY = 86_400_000;

interface LineItem { title: string; quantity: number; productId?: string; price?: number }

export type Outcome = "delivered" | "rto" | "cancelled" | "open";
export type OpenStage = "not_shipped" | "in_transit" | "ndr";

function normTitle(t: string): string {
  return t.toLowerCase().replace(/&amp;/g, "&").replace(/\s*&\s*/g, " and ").replace(/\s+/g, " ").trim();
}

// Ad set names carry "– Copy" suffixes and stray punctuation.
function normAdSet(t: string): string {
  return normTitle(t).replace(/[–-]\s*copy(\s*\d+)?$/i, "").replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

const catalogCache = new Map<StoreId, { at: number; products: ShopifyProduct[] }>();
async function catalog(brand: StoreId): Promise<ShopifyProduct[]> {
  const hit = catalogCache.get(brand);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.products;
  const products = (await fetchShopifyProducts(brand).catch(() => null)) ?? [];
  // Keep the old copy when Shopify is unreachable rather than caching nothing.
  if (products.length || !hit) catalogCache.set(brand, { at: Date.now(), products });
  return products.length ? products : hit?.products ?? [];
}

function keyResolver(products: ShopifyProduct[]) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const byTitle = new Map(products.map((p) => [normTitle(p.title), p]));
  return (li: LineItem): { key: string; product: ShopifyProduct | undefined } => {
    const product = (li.productId && byId.get(String(li.productId))) || byTitle.get(normTitle(li.title));
    const key = product ? `p:${product.id}` : li.productId ? `p:${li.productId}` : `t:${normTitle(li.title)}`;
    return { key, product };
  };
}

function parseItems(json: string): LineItem[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((li) => li && li.title && Number(li.quantity) > 0) : [];
  } catch {
    return [];
  }
}

// ── Product list ────────────────────────────────────────────────────────────

export interface DiagnosisProduct {
  key: string; title: string; imageUrl: string | null; status: string | null;
  orders: number; units: number; firstOrder: string; lastOrder: string; last30Orders: number;
}

export async function listDiagnosisProducts(brand: StoreId): Promise<DiagnosisProduct[]> {
  const db = getDb(brand);
  const [orders, products] = await Promise.all([
    db.order.findMany({ where: { brand }, select: { name: true, createdAt: true, lineItems: true, financialStatus: true } }),
    catalog(brand),
  ]);
  const resolve = keyResolver(products);
  const since30 = Date.now() - 30 * DAY;
  const acc = new Map<string, DiagnosisProduct & { names: Set<string> }>();
  for (const o of orders) {
    const day = toISTDate(o.createdAt.toISOString());
    for (const li of parseItems(o.lineItems)) {
      const { key, product } = resolve(li);
      let a = acc.get(key);
      if (!a) {
        a = { key, title: product?.title ?? li.title, imageUrl: product?.imageUrl ?? null, status: product?.status ?? null,
          orders: 0, units: 0, firstOrder: day, lastOrder: day, last30Orders: 0, names: new Set() };
        acc.set(key, a);
      }
      if (!a.names.has(o.name)) {
        a.names.add(o.name);
        a.orders++;
        if (o.createdAt.getTime() >= since30) a.last30Orders++;
      }
      a.units += Number(li.quantity);
      if (day < a.firstOrder) a.firstOrder = day;
      if (day > a.lastOrder) a.lastOrder = day;
    }
  }
  return [...acc.values()]
    .map((a) => { const p: DiagnosisProduct & { names?: Set<string> } = { ...a }; delete p.names; return p; })
    .sort((x, y) => y.last30Orders - x.last30Orders || y.orders - x.orders);
}

// ── Ad set mapping ──────────────────────────────────────────────────────────

const adSetKey = (brand: StoreId) => `${brand}:diagnosis_adsets`;

async function savedAdSetMap(brand: StoreId): Promise<Record<string, string[]>> {
  const row = await mainDb.setting.findUnique({ where: { key: adSetKey(brand) } });
  if (!row?.value) return {};
  try {
    const v = JSON.parse(row.value);
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

export async function saveAdSetsForProduct(brand: StoreId, productKey: string, adSets: string[] | null): Promise<void> {
  const map = await savedAdSetMap(brand);
  if (adSets === null) delete map[productKey];
  else map[productKey] = [...new Set(adSets.map(String))];
  await mainDb.setting.upsert({
    where: { key: adSetKey(brand) },
    update: { value: JSON.stringify(map) },
    create: { key: adSetKey(brand), value: JSON.stringify(map) },
  });
}

// An ad set is auto-matched when its cleaned name (2+ words) appears inside
// the product title, or the title inside the ad set name, or (looseMatches
// below) it fits this product's title loosely and no other product's. An ad
// set that matches another product too is never auto-matched.
function autoMatches(adSetName: string, title: string): boolean {
  const a = normAdSet(adSetName);
  const t = normAdSet(title);
  if (!a || a.split(" ").length < 2) return false;
  return t.includes(a) || a.includes(t);
}

// Looser match for ad sets named with a typo or a shortened title
// ("Classic hemetite bracelet", "Classic Wooden Stretch Bracelet" for
// "Classic Hematite & Wooden Stretch Bracelet"): every meaningful word of the
// ad set is in the title, in any order, allowing one wrong letter in words of
// 5+ letters. Generic names ("Signet Ring", "rope chain") fit many products,
// so the caller uses this only when the ad set fits no other product.
const LOOSE_STOP = new Set(["and", "for", "men", "mens", "s", "the", "of", "with", "adset", "ad", "set", "copy"]);
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0];
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j];
      d[j] = Math.min(d[j] + 1, d[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length];
}
function looseMatches(adSetName: string, title: string): boolean {
  const words = normAdSet(adSetName).split(" ").filter((w) => w && !LOOSE_STOP.has(w));
  if (words.length < 2) return false;
  const tw = normAdSet(title).split(" ");
  return words.every((w) => tw.some((x) => x === w || (w.length >= 5 && x.length >= 5 && editDistance(w, x) <= 1)));
}

// ── Diagnosis ───────────────────────────────────────────────────────────────

export interface DiagnosisDay {
  date: string;
  orders: number; units: number; delivered: number; rto: number; cancelled: number; open: number;
  cod: number; partial: number; prepaid: number; // partial = Partial Paid (COD + PPCOD tag)
  revenue: number; productCost: number; shipping: number; gst: number; txnFee: number; rtoPackaging: number;
  aiCalls: number; aiCost: number; adSpend: number; profit: number;
}

// PARTIAL = Partial Paid: a COD shipment with the PPCOD tag (lib/paymentType.ts).
export type PaymentKind = "COD" | "PARTIAL" | "PREPAID";

export interface Split {
  orders: number; delivered: number; rto: number; cancelled: number; open: number;
  revenue: number; profitBeforeAds: number;
}

export interface DiagnosisOrder {
  name: string; date: string; paymentType: PaymentKind; outcome: Outcome; stage: OpenStage | null;
  status: string | null; units: number; value: number; shipping: number; aiCalls: number; profitBeforeAds: number;
  state: string | null; courier: string | null;
}

export interface Diagnosis {
  product: { key: string; title: string; imageUrl: string | null; status: string | null; firstOrder: string | null; unitCost: number | null; packaging: number | null };
  range: { since: string; until: string };
  assumptions: { gstRate: number; txnFeeRate: number; rtoPackaging: number; aiCallCost: number };
  totals: {
    orders: number; units: number; delivered: number; rto: number; cancelled: number;
    open: number; openNotShipped: number; openInTransit: number; openNdr: number;
    rtoRate: number | null; cancelRate: number | null; deliveryRate: number | null;
    revenue: number; productCost: number; shipping: number; gst: number; txnFee: number; rtoPackaging: number;
    aiCalls: number; aiCallsCod: number; aiCallsNdr: number; aiCost: number; adSpend: number;
    profitBeforeAds: number; profit: number; profitPerOrder: number | null;
    adCostPerOrder: number | null; breakEvenAdCostPerOrder: number | null;
    avgOrderValue: number | null; avgShippingPerShipped: number | null;
    openValue: number; expectedOpenProfit: number; expectedProfit: number;
  };
  byPayment: Record<PaymentKind, Split>;
  daily: DiagnosisDay[];
  adSets: { name: string; spend: number; firstDate: string; lastDate: string; selected: boolean; auto: boolean }[];
  adSetsSaved: boolean;
  ads: { adSet: string; ad: string; spend: number; purchases: number; costPerPurchase: number | null; firstDate: string; lastDate: string; status: string }[];
  states: { state: string; orders: number; delivered: number; rto: number; rtoRate: number | null }[];
  couriers: { courier: string; shipped: number; delivered: number; rto: number; rtoRate: number | null }[];
  orders: DiagnosisOrder[];
}

const emptySplit = (): Split => ({ orders: 0, delivered: 0, rto: 0, cancelled: 0, open: 0, revenue: 0, profitBeforeAds: 0 });
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const r0 = (n: number) => Math.round(n);

function emptyDay(date: string): DiagnosisDay {
  return { date, orders: 0, units: 0, delivered: 0, rto: 0, cancelled: 0, open: 0, cod: 0, partial: 0, prepaid: 0,
    revenue: 0, productCost: 0, shipping: 0, gst: 0, txnFee: 0, rtoPackaging: 0, aiCalls: 0, aiCost: 0, adSpend: 0, profit: 0 };
}

const NOT_SHIPPED = new Set(["pending", "new_order", "pickup_scheduled"]);

export async function diagnoseProduct(brand: StoreId, productKey: string, since: string, until: string): Promise<Diagnosis | null> {
  const db = getDb(brand);
  const fromMs = Date.parse(`${since}T00:00:00+05:30`);
  const toMs = Date.parse(`${until}T00:00:00+05:30`) + DAY;

  const [orders, products, costRows, settingRows, prefixRow] = await Promise.all([
    db.order.findMany({ where: { brand }, select: { name: true, createdAt: true, totalPrice: true, financialStatus: true, cancelledAt: true, lineItems: true } }),
    catalog(brand),
    db.productCost.findMany({ where: { brand } }),
    mainDb.setting.findMany({ where: { key: { startsWith: `${brand}:` } } }),
    db.setting.findUnique({ where: { key: `${brand}:shipmozo_order_prefix` } }),
  ]);
  const resolve = keyResolver(products);
  const settings: Record<string, string> = {};
  for (const s of settingRows) settings[s.key.slice(brand.length + 1)] = s.value;
  const aiCallCost = getAICallCost(settings);
  const gstRate = PNL_GST_RATE_BY_BRAND[brand] ?? GST_RATE;
  const costs: ProductCostEntry[] = costRows.map((c) => ({ productId: c.productId, title: c.title, product: c.product, transport: c.transport, packaging: c.packaging, shipping: c.shipping, transactionFee: c.transactionFee }));
  const matchCost = makeLineMatcher(costs);

  // Orders of this product, with its share of each order.
  type Hit = { o: (typeof orders)[number]; units: number; share: number; li: LineItem; title: string; product?: ShopifyProduct };
  const hits: Hit[] = [];
  let firstOrderMs: number | null = null;
  for (const o of orders) {
    const items = parseItems(o.lineItems);
    const mine = items.map((li) => ({ li, r: resolve(li) })).filter((x) => x.r.key === productKey);
    if (!mine.length) continue;
    const t = o.createdAt.getTime();
    if (firstOrderMs === null || t < firstOrderMs) firstOrderMs = t;
    if (t < fromMs || t >= toMs) continue;
    const units = mine.reduce((s, x) => s + Number(x.li.quantity), 0);
    const allPriced = items.every((li) => Number(li.price) > 0);
    const share = allPriced
      ? mine.reduce((s, x) => s + Number(x.li.price) * Number(x.li.quantity), 0) / items.reduce((s, li) => s + Number(li.price) * Number(li.quantity), 0)
      : units / items.reduce((s, li) => s + Number(li.quantity), 0);
    hits.push({ o, units, share, li: mine[0].li, title: mine[0].r.product?.title ?? mine[0].li.title, product: mine[0].r.product });
  }

  const catalogProduct = products.find((p) => `p:${p.id}` === productKey);
  const anyTitle = catalogProduct?.title ?? hits[0]?.title;
  if (!anyTitle && firstOrderMs === null) return null;
  const costEntry = hits[0] ? matchCost({ title: hits[0].li.title, productId: hits[0].li.productId }) : catalogProduct ? matchCost({ title: catalogProduct.title, productId: catalogProduct.id }) : null;
  const unitCost = costEntry ? costEntry.product + costEntry.transport + costEntry.packaging : null;

  const names = hits.map((h) => h.o.name);
  const shipments = names.length
    ? await db.shipment.findMany({ where: { brand, provider: "shipmozo", shopifyOrderName: { in: names } }, select: { shopifyOrderName: true, orderId: true, status: true, paymentType: true, orderTags: true, courier: true, consigneeState: true } })
    : [];
  const shipByName = new Map(shipments.map((s) => [s.shopifyOrderName, s]));
  const prefix = prefixRow?.value?.trim() ?? "";
  const oidOf = (name: string) => shipByName.get(name)?.orderId ?? (prefix ? `${prefix}${orderNumberOf(name)}` : null);
  const oids = names.map(oidOf).filter((x): x is string => !!x);

  const [wallet, calls, adRows] = await Promise.all([
    oids.length
      ? db.walletTransaction.findMany({ where: { brand, orderId: { in: oids }, NOT: { narration: "Wallet Recharged" } }, select: { orderId: true, narration: true, amount: true } })
      : Promise.resolve([]),
    names.length
      ? db.voiceAgentLog.findMany({
          where: { brand, orderId: { in: names }, endpoint: { in: ["plivo-webhook", "ndr-call-webhook"] }, requestJson: { contains: '"status":"connected"' } },
          select: { id: true, orderId: true, endpoint: true, interactionId: true },
        })
      : Promise.resolve([]),
    db.metaAdHealth.findMany({ where: { brand }, select: { date: true, adSetName: true, entityName: true, spend: true, purchases: true, status: true } }),
  ]);

  const walletNet = new Map<string, number>();
  const rtoDeducted = new Map<string, number>();
  const rtoRefunded = new Map<string, number>();
  for (const w of wallet) {
    if (!w.orderId) continue;
    walletNet.set(w.orderId, (walletNet.get(w.orderId) ?? 0) + w.amount);
    const n = w.narration.trim().toLowerCase();
    if (n === "order rto amount deducted") rtoDeducted.set(w.orderId, (rtoDeducted.get(w.orderId) ?? 0) + Math.abs(w.amount));
    if (n === "order rto amount refund") rtoRefunded.set(w.orderId, (rtoRefunded.get(w.orderId) ?? 0) + Math.abs(w.amount));
  }
  const seenCalls = new Set<string>();
  const callsByOrder = new Map<string, { cod: number; ndr: number }>();
  for (const c of calls) {
    const k = c.interactionId ?? `id:${c.id}`;
    if (seenCalls.has(k) || !c.orderId) continue;
    seenCalls.add(k);
    const e = callsByOrder.get(c.orderId) ?? { cod: 0, ndr: 0 };
    if (c.endpoint === "plivo-webhook") e.cod++; else e.ndr++;
    callsByOrder.set(c.orderId, e);
  }

  // Ad sets: saved choice for this product, else auto-match by name.
  const saved = (await savedAdSetMap(brand))[productKey];
  const title = anyTitle ?? productKey;
  const adSetAgg = new Map<string, { spend: number; firstDate: string; lastDate: string }>();
  for (const a of adRows) {
    if (!a.adSetName) continue;
    const e = adSetAgg.get(a.adSetName) ?? { spend: 0, firstDate: a.date, lastDate: a.date };
    e.spend += a.spend;
    if (a.date < e.firstDate) e.firstDate = a.date;
    if (a.date > e.lastDate) e.lastDate = a.date;
    adSetAgg.set(a.adSetName, e);
  }
  // An ad set that fits several products ("Signet Ring", "rope chain") is
  // left for the owner to tick, so its spend is not counted in each of them.
  const otherTitles = products.filter((p) => `p:${p.id}` !== productKey).map((p) => p.title);
  const autoSet = new Set([...adSetAgg.keys()].filter((n) => {
    if (otherTitles.some((o) => autoMatches(n, o))) return false;
    if (autoMatches(n, title)) return true;
    return looseMatches(n, title) && !otherTitles.some((o) => looseMatches(n, o));
  }));
  const selected = new Set(saved ?? [...autoSet]);

  // Per-day buckets across the range (capped at the product's first order).
  const startMs = Math.max(fromMs, firstOrderMs !== null ? Date.parse(`${toISTDate(new Date(firstOrderMs).toISOString())}T00:00:00+05:30`) : fromMs);
  const days = new Map<string, DiagnosisDay>();
  for (let t = startMs; t < toMs && t <= Date.now() + DAY; t += DAY) {
    const d = toISTDate(new Date(t).toISOString());
    days.set(d, emptyDay(d));
  }
  const dayOf = (d: string) => {
    let x = days.get(d);
    if (!x) { x = emptyDay(d); days.set(d, x); }
    return x;
  };

  const T = {
    orders: 0, units: 0, delivered: 0, rto: 0, cancelled: 0, open: 0, openNotShipped: 0, openInTransit: 0, openNdr: 0,
    revenue: 0, productCost: 0, shipping: 0, gst: 0, txnFee: 0, rtoPackaging: 0, aiCallsCod: 0, aiCallsNdr: 0, aiCost: 0, adSpend: 0,
    openValue: 0, settledShipping: 0, settledCount: 0,
  };
  const byPayment: Record<PaymentKind, Split> = { COD: emptySplit(), PARTIAL: emptySplit(), PREPAID: emptySplit() };
  const stateAgg = new Map<string, { orders: number; delivered: number; rto: number }>();
  const courierAgg = new Map<string, { shipped: number; delivered: number; rto: number }>();
  const orderRows: DiagnosisOrder[] = [];
  const openOrders: { value: number; units: number; shipping: number; shipped: boolean }[] = [];

  for (const h of hits) {
    const o = h.o;
    const s = shipByName.get(o.name);
    const oid = oidOf(o.name);
    const value = o.totalPrice * h.share;
    const shipping = oid ? -(walletNet.get(oid) ?? 0) * h.share : 0;
    const rtoByPassbook = oid ? (rtoDeducted.get(oid) ?? 0) > (rtoRefunded.get(oid) ?? 0) : false;
    let outcome: Outcome;
    if (rtoByPassbook || s?.status === "rto") outcome = "rto";
    else if (s?.status === "delivered") outcome = "delivered";
    else if (o.financialStatus === "VOIDED" || o.cancelledAt || s?.status === "cancelled") outcome = "cancelled";
    else outcome = "open";
    const stage: OpenStage | null = outcome !== "open" ? null : !s || NOT_SHIPPED.has(s.status) ? "not_shipped" : s.status === "undelivered" ? "ndr" : "in_transit";
    const paymentType: PaymentKind = s?.paymentType ? (s.paymentType.toUpperCase() === "PREPAID" ? "PREPAID" : isPartialPaid(s.paymentType, s.orderTags) ? "PARTIAL" : "COD") : o.financialStatus === "PAID" ? "PREPAID" : "COD";
    const c = callsByOrder.get(o.name) ?? { cod: 0, ndr: 0 };
    const aiCalls = (c.cod + c.ndr) * h.share;
    const aiCost = aiCalls * aiCallCost;

    let revenue = 0, productCost = 0, gst = 0, txnFee = 0, rtoPackaging = 0;
    if (outcome === "delivered") {
      revenue = value;
      productCost = (unitCost ?? 0) * h.units;
      gst = value * gstRate;
      txnFee = value * TXN_FEE_RATE;
    } else if (outcome === "rto") {
      rtoPackaging = RTO_PACKAGING_COST * h.units;
    }
    const profitBeforeAds = revenue - productCost - gst - txnFee - rtoPackaging - shipping - aiCost;

    const day = dayOf(toISTDate(o.createdAt.toISOString()));
    day.orders++; day.units += h.units; day[outcome]++;
    if (paymentType === "COD") day.cod++; else if (paymentType === "PARTIAL") day.partial++; else day.prepaid++;
    day.revenue += revenue; day.productCost += productCost; day.shipping += shipping; day.gst += gst; day.txnFee += txnFee;
    day.rtoPackaging += rtoPackaging; day.aiCalls += aiCalls; day.aiCost += aiCost;

    T.orders++; T.units += h.units; T[outcome]++;
    if (stage === "not_shipped") T.openNotShipped++; else if (stage === "in_transit") T.openInTransit++; else if (stage === "ndr") T.openNdr++;
    T.revenue += revenue; T.productCost += productCost; T.shipping += shipping; T.gst += gst; T.txnFee += txnFee; T.rtoPackaging += rtoPackaging;
    T.aiCallsCod += c.cod * h.share; T.aiCallsNdr += c.ndr * h.share; T.aiCost += aiCost;
    if (outcome === "delivered" || outcome === "rto") { T.settledShipping += shipping; T.settledCount++; }
    if (outcome === "open") { T.openValue += value; openOrders.push({ value, units: h.units, shipping, shipped: stage !== "not_shipped" }); }

    const p = byPayment[paymentType];
    p.orders++; p[outcome]++; p.revenue += revenue; p.profitBeforeAds += profitBeforeAds;

    const shippedOrDone = outcome === "delivered" || outcome === "rto" || stage === "in_transit" || stage === "ndr";
    if (shippedOrDone) {
      const st = s?.consigneeState?.trim() || "Unknown";
      const se = stateAgg.get(st) ?? { orders: 0, delivered: 0, rto: 0 };
      se.orders++; if (outcome === "delivered") se.delivered++; if (outcome === "rto") se.rto++;
      stateAgg.set(st, se);
      const cr = s?.courier?.trim() || "Unknown";
      const ce = courierAgg.get(cr) ?? { shipped: 0, delivered: 0, rto: 0 };
      ce.shipped++; if (outcome === "delivered") ce.delivered++; if (outcome === "rto") ce.rto++;
      courierAgg.set(cr, ce);
    }

    orderRows.push({
      name: o.name, date: toISTDate(o.createdAt.toISOString()), paymentType, outcome, stage, status: s?.status ?? null,
      units: h.units, value: r0(value), shipping: r0(shipping), aiCalls: Math.round(aiCalls * 10) / 10, profitBeforeAds: r0(profitBeforeAds),
      state: s?.consigneeState ?? null, courier: s?.courier ?? null,
    });
  }

  // Ad spend of the selected ad sets, by spend date, inside the range.
  const adAgg = new Map<string, { adSet: string; ad: string; spend: number; purchases: number; firstDate: string; lastDate: string; status: string }>();
  for (const a of adRows) {
    if (!selected.has(a.adSetName)) continue;
    const t = Date.parse(`${a.date}T00:00:00+05:30`);
    if (t < fromMs || t >= toMs) continue;
    dayOf(a.date).adSpend += a.spend;
    T.adSpend += a.spend;
    const k = `${a.adSetName}\u0000${a.entityName}`;
    const e = adAgg.get(k) ?? { adSet: a.adSetName, ad: a.entityName, spend: 0, purchases: 0, firstDate: a.date, lastDate: a.date, status: a.status };
    e.spend += a.spend; e.purchases += a.purchases;
    if (a.date < e.firstDate) e.firstDate = a.date;
    if (a.date >= e.lastDate) { e.lastDate = a.date; e.status = a.status; }
    adAgg.set(k, e);
  }

  const daily = [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => {
    d.profit = d.revenue - d.productCost - d.shipping - d.gst - d.txnFee - d.rtoPackaging - d.aiCost - d.adSpend;
    for (const k of ["revenue", "productCost", "shipping", "gst", "txnFee", "rtoPackaging", "aiCost", "adSpend", "profit"] as const) d[k] = Math.round(d[k] * 100) / 100;
    d.aiCalls = Math.round(d.aiCalls * 10) / 10;
    return d;
  });

  const profitBeforeAds = T.revenue - T.productCost - T.shipping - T.gst - T.txnFee - T.rtoPackaging - T.aiCost;
  const profit = profitBeforeAds - T.adSpend;
  const settled = T.delivered + T.rto;
  const deliveryRate = settled > 0 ? T.delivered / settled : null;
  const avgShip = T.settledCount > 0 ? T.settledShipping / T.settledCount : 0;

  // Expected profit still to come from open orders, at this product's own
  // delivery rate: the delivered share earns its margin, the rest loses RTO
  // packaging. Shipping already charged is inside `profit`; an order not
  // charged yet is expected to cost the average of finished orders.
  let expectedOpenProfit = 0;
  if (deliveryRate !== null) {
    for (const x of openOrders) {
      const margin = x.value * (1 - gstRate - TXN_FEE_RATE) - (unitCost ?? 0) * x.units;
      expectedOpenProfit += deliveryRate * margin - (1 - deliveryRate) * RTO_PACKAGING_COST * x.units - (x.shipping > 0 ? 0 : avgShip);
    }
  }

  const adSetsList = [...adSetAgg.entries()]
    .map(([name, e]) => ({ name, spend: r0(e.spend), firstDate: e.firstDate, lastDate: e.lastDate, selected: selected.has(name), auto: autoSet.has(name) }))
    .sort((a, b) => Number(b.selected) - Number(a.selected) || Number(b.auto) - Number(a.auto) || b.spend - a.spend);

  const round = (s: Split): Split => ({ ...s, revenue: r0(s.revenue), profitBeforeAds: r0(s.profitBeforeAds) });

  return {
    product: {
      key: productKey, title, imageUrl: catalogProduct?.imageUrl ?? hits[0]?.product?.imageUrl ?? null, status: catalogProduct?.status ?? null,
      firstOrder: firstOrderMs !== null ? toISTDate(new Date(firstOrderMs).toISOString()) : null,
      unitCost: costEntry ? costEntry.product + costEntry.transport : null, packaging: costEntry ? costEntry.packaging : null,
    },
    range: { since, until },
    assumptions: { gstRate, txnFeeRate: TXN_FEE_RATE, rtoPackaging: RTO_PACKAGING_COST, aiCallCost },
    totals: {
      orders: T.orders, units: T.units, delivered: T.delivered, rto: T.rto, cancelled: T.cancelled,
      open: T.open, openNotShipped: T.openNotShipped, openInTransit: T.openInTransit, openNdr: T.openNdr,
      rtoRate: pct(T.rto, settled), cancelRate: pct(T.cancelled, T.orders), deliveryRate: pct(T.delivered, settled),
      revenue: r0(T.revenue), productCost: r0(T.productCost), shipping: r0(T.shipping), gst: r0(T.gst), txnFee: r0(T.txnFee), rtoPackaging: r0(T.rtoPackaging),
      aiCalls: Math.round(T.aiCallsCod + T.aiCallsNdr), aiCallsCod: Math.round(T.aiCallsCod), aiCallsNdr: Math.round(T.aiCallsNdr), aiCost: r0(T.aiCost), adSpend: r0(T.adSpend),
      profitBeforeAds: r0(profitBeforeAds), profit: r0(profit), profitPerOrder: T.orders ? r0(profit / T.orders) : null,
      adCostPerOrder: T.orders ? r0(T.adSpend / T.orders) : null,
      // Ad cost per order above which the product loses money: expected
      // profit before ads (open orders included) per order.
      breakEvenAdCostPerOrder: T.orders && deliveryRate !== null ? r0((profitBeforeAds + expectedOpenProfit) / T.orders) : null,
      avgOrderValue: T.orders ? r0(hits.reduce((s, h) => s + h.o.totalPrice * h.share, 0) / T.orders) : null,
      avgShippingPerShipped: T.settledCount ? r0(avgShip) : null,
      openValue: r0(T.openValue), expectedOpenProfit: r0(expectedOpenProfit), expectedProfit: r0(profit + expectedOpenProfit),
    },
    byPayment: { COD: round(byPayment.COD), PARTIAL: round(byPayment.PARTIAL), PREPAID: round(byPayment.PREPAID) },
    daily,
    adSets: adSetsList,
    adSetsSaved: !!saved,
    ads: [...adAgg.values()]
      .map((a) => ({ ...a, spend: r0(a.spend), costPerPurchase: a.purchases > 0 ? r0(a.spend / a.purchases) : null }))
      .sort((a, b) => b.spend - a.spend),
    states: [...stateAgg.entries()].map(([state, e]) => ({ state, ...e, rtoRate: pct(e.rto, e.delivered + e.rto) })).sort((a, b) => b.orders - a.orders),
    couriers: [...courierAgg.entries()].map(([courier, e]) => ({ courier, ...e, rtoRate: pct(e.rto, e.delivered + e.rto) })).sort((a, b) => b.shipped - a.shipped),
    orders: orderRows.sort((a, b) => b.date.localeCompare(a.date) || b.name.localeCompare(a.name)),
  };
}
