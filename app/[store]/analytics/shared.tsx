"use client";
import { useEffect, useState } from "react";
import { todayIST, toISTDate } from "@/lib/format";
import { rtoEventsFromPassbook, type PnlShipment, type PnlWalletTx } from "@/lib/pnlDaily";
import type { ProductCostEntry } from "@/lib/costs";
import type { ShopifyOrder, SalesAnalytics } from "@/lib/shopify";
import type { DailyRow } from "@/lib/data";

// Shared by the Analytics cards that read P&L data (Sales, Profit & RTO;
// Prepaid vs COD; Top RTO products): one data load, the date-bucket helpers,
// and the Day/Week/Month picker. The data is the same set the P&L page
// loads, fetched once; cards bucket it in the browser.

export type Grain = "day" | "week" | "month";

export const C = { ink: "#101a33", dim: "#4a5670", faint: "#8a94aa", border: "#e6e9f1", soft: "#eceff6", good: "#0f9960", bad: "#dc2f4a" };
export const card: React.CSSProperties = { background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "16px", boxShadow: "0 1px 2px rgba(16,26,51,0.04), 0 1px 3px rgba(16,26,51,0.06)" };
export const DAY = 86_400_000;
// Where the chart starts at the earliest. Zyvor has 10 pre-launch orders from
// Aug/Oct 2025; its real sales start in June 2026 (owner, 2026-09-30).
// Other brands start at their first order.
export const TREND_START: Record<string, string> = { zyvor: "2026-06-01" };

export interface Source {
  orders: ShopifyOrder[];
  daily: DailyRow[];
  shipments: PnlShipment[];
  walletTx: PnlWalletTx[];
  productCosts: ProductCostEntry[];
  settings: Record<string, string>;
  salesByDate: Record<string, SalesAnalytics> | null; // null = Shopify unreachable
  aiCallsByDate: Record<string, number>; // answered AI calls per day, for the P&L's AI Calls cost
}


export function shortInr(n: number): string {
  const a = Math.abs(n);
  const s = n < 0 ? "-" : "";
  if (a >= 100000) return `${s}₹${(a / 100000).toFixed(1)}L`;
  if (a >= 1000) return `${s}₹${(a / 1000).toFixed(1)}K`;
  return `${s}₹${Math.round(a)}`;
}

export function datesBetween(since: string, until: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${since}T00:00:00Z`), end = Date.parse(`${until}T00:00:00Z`); t <= end; t += DAY) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

export function bucketKey(date: string, grain: Grain): string {
  if (grain === "day") return date;
  if (grain === "month") return date.slice(0, 7);
  const t = Date.parse(`${date}T00:00:00Z`);
  const dow = (new Date(t).getUTCDay() + 6) % 7; // Monday = 0
  return new Date(t - dow * DAY).toISOString().slice(0, 10);
}

// Axis label. Months carry the full year ("Sept 2026"): a 2-digit year
// ("Sept 26") read as the 26th of the month.
export function bucketLabel(key: string, grain: Grain): string {
  const opts: Intl.DateTimeFormatOptions = grain === "month" ? { month: "short", year: "numeric", timeZone: "UTC" } : { day: "numeric", month: "short", timeZone: "UTC" };
  const d = new Date(`${grain === "month" ? `${key}-01` : key}T00:00:00Z`);
  return (grain === "week" ? "Wk " : "") + d.toLocaleDateString("en-IN", opts);
}

// Tooltip heading: the exact dates a point covers, e.g. "1 – 30 Sept 2026".
export function spanLabel(from: string, to: string): string {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { ...o, timeZone: "UTC" });
  if (from === to) return f(from, { day: "numeric", month: "short", year: "numeric" });
  if (from.slice(0, 7) === to.slice(0, 7)) return `${f(from, { day: "numeric" })} – ${f(to, { day: "numeric", month: "short", year: "numeric" })}`;
  return `${f(from, { day: "numeric", month: "short" })} – ${f(to, { day: "numeric", month: "short", year: "numeric" })}`;
}

export function autoGrain(days: number): Grain {
  if (days > 370) return "month";
  if (days > 92) return "week";
  return "day";
}

export class HttpError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const d = await r.json().catch(() => ({}));
  if (!r.ok || d?.error) throw new HttpError(`${url.split("?")[0]}: ${d?.error ?? `HTTP ${r.status}`}`, r.status);
  return d as T;
}

export function firstOrderDate(store: string, orders: ShopifyOrder[]): string | null {
  return TREND_START[store] ?? orders.reduce<string | null>((min, o) => {
    const d = toISTDate(o.createdAt);
    return min === null || d < min ? d : min;
  }, null);
}


// Dates the cards cover for the page's range: never before the brand's real
// start ("All-time" asks from 2000-01-01).
export function rangeDates(store: string, orders: ShopifyOrder[], range: { since: string; until: string }): string[] {
  const first = firstOrderDate(store, orders);
  const since = first && range.since < first ? first : range.since;
  return since > range.until ? [] : datesBetween(since, range.until);
}

export function fullDays(key: string, grain: Grain): number {
  return grain === "day" ? 1 : grain === "week" ? 7 : new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0).getDate();
}

// Loads the P&L data set once for all cards. `forbidden` = the login has no
// P&L access (the cards are for admins and hide themselves).
export function useAnalyticsSource(store: string) {
  const [src, setSrc] = useState<Source | null>(null);
  const [error, setError] = useState("");
  const [forbidden, setForbidden] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const until = todayIST();
    Promise.all([
      getJson<{ orders: ShopifyOrder[] }>(`/api/shopify/orders?since=2000-01-01&until=${until}`),
      getJson<{ daily: DailyRow[] }>(`/api/meta/insights?since=2000-01-01&until=${until}`),
      getJson<{ shipments: PnlShipment[] }>("/api/shipmozo/shipments/all"),
      getJson<{ transactions: PnlWalletTx[] }>("/api/shipmozo/wallet-transactions"),
      getJson<{ products: ProductCostEntry[] }>("/api/product-costs"),
      getJson<Record<string, string>>("/api/settings/public"),
      getJson<{ byDate: Record<string, number> }>("/api/pnl/ai-calls"),
    ])
      .then(async ([o, m, s, w, pc, st, ac]) => {
        const orders = o.orders ?? [];
        const from = firstOrderDate(store, orders) ?? until;
        // Shopify net sales per day, as the P&L's statement uses. If Shopify
        // is unreachable the trend chart falls back to order value and says so.
        const sales = await getJson<{ days: Record<string, SalesAnalytics> }>(`/api/shopify/sales-analytics?since=${from}&until=${until}&by=day`)
          .then((d) => d.days ?? {})
          .catch((e) => { if (e instanceof HttpError && e.status === 403) throw e; return null; });
        if (cancelled) return;
        setSrc({ orders, daily: m.daily ?? [], shipments: s.shipments ?? [], walletTx: w.transactions ?? [], productCosts: pc.products ?? [], settings: st ?? {}, salesByDate: sales, aiCallsByDate: ac.byDate ?? {} });
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof HttpError && e.status === 403) setForbidden(true);
        else setError(e instanceof Error ? e.message : String(e));
      });
    return () => { cancelled = true; };
  }, [store]);
  return { src, error, forbidden };
}

export function GrainPicker({ value, onChange, autoGrainNow }: { value: Grain | "auto"; onChange: (g: Grain | "auto") => void; autoGrainNow?: Grain }) {
  return (
    <div role="group" aria-label="Group by" style={{ display: "inline-flex", gap: "2px", padding: "3px", background: C.soft, border: `1px solid ${C.border}`, borderRadius: "10px" }}>
      {(["auto", "day", "week", "month"] as const).map((g) => {
        const on = value === g;
        return (
          <button key={g} onClick={() => onChange(g)} aria-pressed={on}
            style={{ padding: "5px 10px", borderRadius: "7px", border: "none", cursor: "pointer", fontSize: "12px", fontWeight: on ? 600 : 500, background: on ? "#ffffff" : "transparent", color: on ? "#4a54e1" : C.dim, boxShadow: on ? "0 1px 2px rgba(16,26,51,0.08)" : "none" }}>
            {g === "auto" ? `Auto${autoGrainNow && value === "auto" ? ` (${autoGrainNow})` : ""}` : g[0].toUpperCase() + g.slice(1)}
          </button>
        );
      })}
    </div>
  );
}

// ── Per-order payment type and delivery outcome ────────────────────────────

export type Payment = "prepaid" | "partial" | "cod";
export type Outcome = "delivered" | "rto" | "cancelled" | "in_progress";

export interface OrderFacts {
  name: string;
  date: string;       // IST order date
  value: number;      // order total
  payment: Payment;
  outcome: Outcome;
  voided: boolean;    // cancelled in Shopify but shipped anyway
  lineItems: ShopifyOrder["lineItems"];
}

// One row per order that counts as ordered: not cancelled in Shopify (VOIDED),
// or cancelled in Shopify but shipped anyway (delivered, RTO or with the
// courier; 6 such orders on 2026-10-01), so RTO totals match the passbook.
// VOIDED orders that never shipped are left out; cancelledBeforeShipping()
// returns their dates so the cards can show them.
// Payment: the shipment's Shipmozo payment type; a COD shipment with the
// PPCOD tag (part-paid COD, ships as COD) is "partial" (Partial Paid). An
// order with no shipment yet: Shopify PAID/REFUNDED = prepaid, anything else
// = COD (a COD order can't be paid before it ships).
// Outcome: RTO when the passbook charged an RTO for its shipment (the single
// source of truth for RTO), else delivered / cancelled from shipment status,
// else still in progress.
const WITH_COURIER = new Set(["delivered", "in_transit", "out_for_delivery", "undelivered"]);
function shippedAnyway(s: PnlShipment | undefined, rtoIds: Set<string>): boolean {
  return !!s && ((!!s.trackingId && rtoIds.has(s.trackingId)) || WITH_COURIER.has(s.status));
}

// IST dates of orders cancelled in Shopify that never shipped (the ones
// orderFacts leaves out).
export function cancelledBeforeShipping(src: Source): string[] {
  const rtoIds = new Set(rtoEventsFromPassbook(src.walletTx).events.map((e) => e.trackingId));
  const shipByName = new Map<string, PnlShipment>();
  for (const s of src.shipments) if (s.shopifyOrderName) shipByName.set(s.shopifyOrderName, s);
  return src.orders
    .filter((o) => o.financialStatus === "VOIDED" && !shippedAnyway(shipByName.get(o.name), rtoIds))
    .map((o) => toISTDate(o.createdAt));
}

export function orderFacts(src: Source): OrderFacts[] {
  const rtoIds = new Set(rtoEventsFromPassbook(src.walletTx).events.map((e) => e.trackingId));
  const shipByName = new Map<string, PnlShipment>();
  for (const s of src.shipments) if (s.shopifyOrderName) shipByName.set(s.shopifyOrderName, s);
  const out: OrderFacts[] = [];
  for (const o of src.orders) {
    const s = shipByName.get(o.name);
    const voided = o.financialStatus === "VOIDED";
    if (voided && !shippedAnyway(s, rtoIds)) continue;
    const pt = s?.paymentType?.toUpperCase();
    const payment: Payment = pt === "PREPAID" ? "prepaid" : pt === "COD" ? (s?.partialPaid ? "partial" : "cod") : (o.financialStatus === "PAID" || o.financialStatus === "REFUNDED") ? "prepaid" : "cod";
    const outcome: Outcome = s?.trackingId && rtoIds.has(s.trackingId) ? "rto" : s?.status === "delivered" ? "delivered" : s?.status === "cancelled" ? "cancelled" : "in_progress";
    out.push({ name: o.name, date: toISTDate(o.createdAt), value: o.totalPrice, payment, outcome, voided, lineItems: o.lineItems ?? [] });
  }
  return out;
}

// Product identity for line items, same keys as /api/analytics/products
// where the line item carries a productId; title otherwise.
export function normTitle(t: string): string {
  return t.toLowerCase().replace(/&/g, "and").replace(/\s+/g, " ").trim();
}
export function productKey(li: { title: string; productId?: string }): string {
  return li.productId ? `p:${li.productId}` : `t:${normTitle(li.title)}`;
}

export interface ProductInfo { key: string; title: string; imageUrl: string | null }

// Product identity + thumbnail for a line item, from the page's product list
// (catalog-matched). Older orders carry only the title, newer ones also the
// productId, so a line item resolves to the catalog product by id OR title,
// and an unmatched one groups by title; one product never shows twice.
export function makeProductLookup(products: ProductInfo[]) {
  const byKey = new Map(products.map((p) => [p.key, p]));
  const byTitle = new Map(products.map((p) => [normTitle(p.title), p]));
  return (li: { title: string; productId?: string }): ProductInfo => {
    const hit = byKey.get(productKey(li)) ?? byTitle.get(normTitle(li.title));
    return hit ?? { key: `t:${normTitle(li.title)}`, title: li.title, imageUrl: null };
  };
}

export function Thumb({ url, size = 32 }: { url: string | null; size?: number }) {
  return url
    // eslint-disable-next-line @next/next/no-img-element
    ? <img src={url} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: "8px", objectFit: "cover", flexShrink: 0, border: `1px solid ${C.border}` }} />
    : <div style={{ width: size, height: size, borderRadius: "8px", background: C.soft, flexShrink: 0 }} />;
}

export const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toFixed(0)}%` : "—");
