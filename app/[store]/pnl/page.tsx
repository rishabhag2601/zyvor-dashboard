"use client";
import { useState, useEffect, useMemo, useCallback, memo } from "react";
import { useParams } from "next/navigation";
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer, Cell,
} from "recharts";
import { inr, inrK, pct, todayIST, toISTDate, fmtDate } from "@/lib/format";
import { GST_RATE, PNL_GST_RATE_BY_BRAND, RTO_PACKAGING_COST, RTO_FALLBACK_SELLING_PRICE, RTO_FALLBACK_PRODUCT_COST } from "@/lib/constants";
import { makeOrderCostCalc, makeLineMatcher, findUnmatchedProductCosts, getRentalCosts, getPersonalCosts, getAdvertisingExtras, getAIModelCosts, type ProductCostEntry } from "@/lib/costs";
import { isStoreId } from "@/lib/stores";
import DateRangePicker from "@/app/components/DateRangePicker";
import type { ShopifyOrder, SalesAnalytics } from "@/lib/shopify";
import type { DailyRow } from "@/lib/data";

interface Shipment {
  id: number;
  trackingId: string | null;
  provider?: string;
  shopifyOrderName: string | null;
  awbNumber: string | null;
  status: string;
  rtoDelivered?: boolean; // true once RTO leg physically completes (re-pack-ready)
  courier: string | null;
  shippingCost: number | null;
  orderDate: string | null;
  statusUpdatedAt: string | null;
  lastSynced: string | null;
}

// Real webparex passbook rows — see WalletTransaction in schema.prisma.
interface WalletTransaction {
  id: number;
  passbookId: number;
  txnDate: string;
  orderId: string | null;
  awb: string | null;
  narration: string;
  category: "FORWARD_SHIPPING" | "RTO_SHIPPING" | "CANCEL_REFUND" | "OTHER";
  type: "DEBIT" | "CREDIT";
  amount: number; // signed
  balance: number | null;
}

interface WalletBalance {
  balance: number;
  totalCredit: number;
  totalDebit: number;
}

function PnLRow({ label, value, indent = 0, bold = false, accent = false, muted = false, separator = false, pctOfGross }: {
  label: string; value: string | number; indent?: number; bold?: boolean; accent?: boolean; muted?: boolean; separator?: boolean; pctOfGross?: number | null;
}) {
  const color = accent
    ? typeof value === "number" && value >= 0 ? "#0f9960" : "#dc2f4a"
    : muted ? "#4a5670" : "#101a33";
  const formatted = typeof value === "number" ? inr(value) : value;
  const pctLabel = pctOfGross === undefined ? null : pctOfGross === null ? "—" : `${pctOfGross.toFixed(1)}% of gross`;
  return (
    <div style={{
      display: "flex", justifyContent: "space-between", padding: separator ? "14px 24px" : "8px 24px",
      paddingLeft: `${24 + indent * 20}px`,
      borderBottom: separator ? "1px solid #e6e9f1" : undefined,
      background: separator ? "rgba(74, 84, 225,0.02)" : undefined,
    }}>
      <span style={{ fontSize: "13px", color: muted ? "#4a5670" : "#101a33", fontWeight: bold ? 700 : 400 }}>{label}</span>
      <span style={{ fontSize: "13px", color, fontWeight: bold ? 700 : 500 }}>
        {formatted}
        {pctLabel !== null && <span style={{ fontSize: "11px", color: "#8a94aa", fontWeight: 400, marginLeft: "6px" }}>({pctLabel})</span>}
      </span>
    </div>
  );
}

function SectionHeader({ title }: { title: string }) {
  return (
    <div style={{ padding: "10px 24px 6px", background: "rgba(74, 84, 225,0.05)" }}>
      <span style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.07em", textTransform: "uppercase", color: "#4a54e1" }}>{title}</span>
    </div>
  );
}

function statusLabel(status: string) {
  switch (status) {
    case "delivered": return "Delivered";
    case "rto": return "RTO";
    case "in_transit": return "In Transit";
    case "out_for_delivery": return "Out for Delivery";
    case "picked_up": return "Picked Up";
    case "cancelled": return "Cancelled";
    case "pending": return "Pending";
    default: return status.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  }
}

function statusColor(status: string) {
  switch (status) {
    case "delivered": return "#0f9960";
    case "rto": return "#dc2f4a";
    case "in_transit": return "#b45309";
    case "out_for_delivery": return "#4a54e1";
    case "cancelled": return "#8a94aa";
    default: return "#4a5670";
  }
}

// Shipment list, memoized and capped. The list holds every shipment ever
// synced (2,000+ and growing) and does not depend on the date range, so
// rendering it in full on every range change froze the page for seconds: it
// added ~29k DOM nodes, and each Recharts label measurement then forced a
// layout of all of them. Now it re-renders only when shipments change, and
// shows the first SHIPMENT_LIST_INITIAL rows until "Show all" is clicked.
const SHIPMENT_LIST_INITIAL = 100;
const ShipmentList = memo(function ShipmentList({ shipments, onDelete }: { shipments: Shipment[]; onDelete: (id: number) => void }) {
  const [showAll, setShowAll] = useState(false);
  if (shipments.length === 0) return null;
  const visible = showAll ? shipments : shipments.slice(0, SHIPMENT_LIST_INITIAL);
  return (
    <>
      <div style={{ overflowX: "auto", maxHeight: "280px", overflowY: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse" }}>
          <thead style={{ position: "sticky", top: 0, background: "#ffffff", zIndex: 10 }}>
            <tr>
              {["Shopify Order", "Order ID", "AWB", "Courier", "Ship Cost", "Status", "Last Synced", ""].map((h) => (
                <th key={h} style={{ textAlign: "left", padding: "10px 14px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#8a94aa", borderBottom: "1px solid #e6e9f1", whiteSpace: "nowrap" }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((s) => (
              <tr key={s.id} style={{ borderBottom: "1px solid #e6e9f1" }}>
                <td style={{ padding: "10px 14px", fontSize: "13px", color: "#101a33" }}>{s.shopifyOrderName ?? "—"}</td>
                <td style={{ padding: "10px 14px", fontSize: "12px", color: "#4a5670", fontFamily: "monospace" }}>{s.trackingId}</td>
                <td style={{ padding: "10px 14px", fontSize: "12px", color: "#4a5670", fontFamily: "monospace" }}>{s.awbNumber ?? "—"}</td>
                <td style={{ padding: "10px 14px", fontSize: "12px", color: "#4a5670" }}>{s.courier ?? "—"}</td>
                <td style={{ padding: "10px 14px", fontSize: "12px", color: s.shippingCost ? "#101a33" : "#8a94aa" }}>
                  {s.shippingCost ? inr(s.shippingCost) : "—"}
                </td>
                <td style={{ padding: "10px 14px" }}>
                  <span style={{ padding: "2px 8px", borderRadius: "4px", fontSize: "11px", fontWeight: 600, background: statusColor(s.status) + "22", color: statusColor(s.status) }}>
                    {statusLabel(s.status)}
                  </span>
                </td>
                <td style={{ padding: "10px 14px", fontSize: "11px", color: "#8a94aa", whiteSpace: "nowrap" }}>
                  {s.lastSynced ? new Date(s.lastSynced).toLocaleDateString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "Never"}
                </td>
                <td style={{ padding: "10px 14px" }}>
                  <button
                    onClick={() => onDelete(s.id)}
                    style={{ padding: "3px 8px", borderRadius: "4px", border: "1px solid #d6dbe6", background: "transparent", color: "#8a94aa", fontSize: "11px", cursor: "pointer" }}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!showAll && shipments.length > SHIPMENT_LIST_INITIAL && (
        <div style={{ padding: "10px 18px", borderTop: "1px solid #e6e9f1", fontSize: "12px", color: "#4a5670" }}>
          Showing {SHIPMENT_LIST_INITIAL} of {shipments.length} shipments.{" "}
          <button
            onClick={() => setShowAll(true)}
            style={{ padding: 0, border: "none", background: "transparent", color: "#4a54e1", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}
          >
            Show all
          </button>
        </div>
      )}
    </>
  );
});

export default function PnLPage() {
  const params = useParams<{ store: string }>();
  const store = isStoreId(params.store) ? params.store : "towish";
  const [orders, setOrders] = useState<ShopifyOrder[]>([]);
  // Full-history, date-range-independent order lookup — used ONLY for the
  // RTO order-matching map below, never for revenue/COGS (those correctly
  // use the range-scoped `orders` above). See /api/shopify/orders/all.
  const [allOrdersByName, setAllOrdersByName] = useState<Map<string, { totalPrice: number; lineItems: { title: string; quantity: number; productId?: string; sku?: string }[] }>>(new Map());
  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [shipments, setShipments] = useState<Shipment[]>([]);
  const [walletTx, setWalletTx] = useState<WalletTransaction[]>([]);
  const [walletBalance, setWalletBalance] = useState<WalletBalance | null>(null);
  const [salesAnalytics, setSalesAnalytics] = useState<SalesAnalytics | null>(null);
  // Real earliest Order.createdAt for this brand — clamps the analytics query
  // span below (see /api/shopify/orders/earliest). null until fetched.
  const [earliestOrderDate, setEarliestOrderDate] = useState<string | null>(null);
  const [productCosts, setProductCosts] = useState<ProductCostEntry[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [newOrderId, setNewOrderId] = useState("");
  const [newOrderName, setNewOrderName] = useState("");

  const today = todayIST();
  const [startDate, setStartDate] = useState(today.slice(0, 7) + "-01");
  const [endDate, setEndDate] = useState(today);
  const handleRangeChange = useCallback((s: string, e: string) => {
    setStartDate(s);
    setEndDate(e);
  }, []);

  const loadShipments = useCallback(() => {
    return fetch("/api/shipmozo/shipments/all").then((r) => r.json()).then((d) => setShipments(d.shipments ?? []));
  }, []);

  const fetchData = useCallback(async (since?: string, until?: string) => {
    setLoading(true);
    const s = since ?? "2026-01-01";
    const u = until ?? todayIST();
    const [od, md, sd, wt, wb, pc, st, ao] = await Promise.all([
      fetch(`/api/shopify/orders?since=${s}&until=${u}`).then((r) => r.json()),
      fetch(`/api/meta/insights?since=${s}&until=${u}`).then((r) => r.json()),
      fetch("/api/shipmozo/shipments/all").then((r) => r.json()),
      fetch("/api/shipmozo/wallet-transactions").then((r) => r.json()),
      fetch("/api/shipmozo/wallet-balance").then((r) => (r.ok ? r.json() : null)),
      fetch("/api/product-costs").then((r) => r.json()),
      fetch("/api/settings/public").then((r) => r.json()),
      fetch("/api/shopify/orders/all").then((r) => r.json()),
    ]);
    setOrders(od.orders ?? []);
    setDaily(md.daily ?? []);
    setShipments(sd.shipments ?? []);
    setWalletTx(wt.transactions ?? []);
    setWalletBalance(wb && !wb.error ? wb : null);
    setProductCosts(pc.products ?? []);
    setSettings(st ?? {});
    setAllOrdersByName(new Map((ao.orders ?? []).map((o: { name: string; totalPrice: number; lineItems: { title: string; quantity: number; productId?: string; sku?: string }[] }) => [o.name, { totalPrice: o.totalPrice, lineItems: o.lineItems }])));
    setLoading(false);
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  // Fetched once — real order history doesn't move fast enough to need
  // re-fetching per range change, and this is only used to clamp the query
  // span below, not to filter/display anything itself.
  useEffect(() => {
    fetch("/api/shopify/orders/earliest").then((r) => r.json()).then((d) => setEarliestOrderDate(d.earliestDate ?? null)).catch(() => setEarliestOrderDate(null));
  }, []);

  // Shopify's own Gross Sales/Discounts/Returns/Net Sales/Taxes for exactly the
  // selected range — unlike the rest of the page (broad-fetch-once, filter
  // client-side), this is an aggregate Shopify computes server-side per window,
  // so it has to be re-fetched whenever the range changes.
  //
  // `since` is clamped to the real earliest order date (never earlier) —
  // DateRangePicker's "All-time" preset hardcodes since=2000-01-01 as a
  // harmless UI default, but sending that literal 26-year span to Shopify's
  // ShopifyQL sales query costs the ENTIRE per-window analytics rate-limit
  // bucket (confirmed live: 1000/1000, vs ~154/1000 for the real ~13-month
  // history), so it reliably throttles and this page silently falls back to
  // the cruder GST-inclusive estimate below. Clamping keeps the query's cost
  // proportional to actual history — dynamic, not a re-hardcoded date, so it
  // stays correct as more data accrues. Bounded ranges the user actually
  // picks are untouched (they're already >= the real earliest order, so the
  // clamp is a no-op for them). Waits for earliestOrderDate to load before
  // firing so the very first call is never made with the unclamped sentinel.
  useEffect(() => {
    if (earliestOrderDate === null) return;
    const effectiveSince = startDate < earliestOrderDate ? earliestOrderDate : startDate;
    let cancelled = false;
    fetch(`/api/shopify/sales-analytics?since=${effectiveSince}&until=${endDate}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled) setSalesAnalytics(d && !d.error ? d : null); })
      .catch(() => { if (!cancelled) setSalesAnalytics(null); });
    return () => { cancelled = true; };
  }, [startDate, endDate, earliestOrderDate]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    await fetch("/api/shipmozo/shipments/sync", { method: "POST" });
    await loadShipments();
    setSyncing(false);
  }, [loadShipments]);

  const handleAddShipment = useCallback(async () => {
    if (!newOrderId.trim()) return;
    await fetch("/api/shipmozo/shipments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderId: newOrderId.trim(), shopifyOrderName: newOrderName.trim() || null }),
    });
    setNewOrderId("");
    setNewOrderName("");
    await loadShipments();
  }, [newOrderId, newOrderName, loadShipments]);

  const handleDeleteShipment = useCallback(async (id: number) => {
    await fetch(`/api/shipmozo/shipments?id=${id}`, { method: "DELETE" });
    await loadShipments();
  }, [loadShipments]);

  // Per-store cost engine: product costs from Settings → Product Costs,
  // fixed costs from per-store settings (towish falls back to legacy constants).
  const calcOrderCosts = useMemo(() => makeOrderCostCalc(store, productCosts), [store, productCosts]);
  const rental = useMemo(() => getRentalCosts(store, settings), [store, settings]);
  const personal = useMemo(() => getPersonalCosts(store, settings), [store, settings]);
  const adExtras = useMemo(() => getAdvertisingExtras(store, settings), [store, settings]);
  const aiModels = useMemo(() => getAIModelCosts(store, settings), [store, settings]);

  const filteredOrders = useMemo(
    () => orders.filter((o) => { const d = toISTDate(o.createdAt); return d >= startDate && d <= endDate; }),
    [orders, startDate, endDate]
  );

  const filteredDaily = useMemo(
    () => daily.filter((d) => d.date >= startDate && d.date <= endDate),
    [daily, startDate, endDate]
  );

  const cancelledOrders = filteredOrders.filter((o) => o.financialStatus === "VOIDED");

  // Order lookup by Shopify name across the FULL order set (not date-filtered)
  // — needed because an RTO's wallet event date can fall in a different range
  // than the order's own createdAt.
  const orderByName = allOrdersByName;

  // ── Wallet ledger (real webparex passbook) — event-dated ──────────────────
  // FORWARD_SHIPPING/RTO_SHIPPING/CANCEL_REFUND are bucketed both by IST date
  // (for the headline P&L lines, which filter on txnDate — event-dated by
  // design) and by orderId (for the daily/table drill-downs below). The RTO
  // Deductions section reads walletTx directly (narration-matched), not this
  // bucketing — see that useMemo for why.
  const {
    walletRtoShippingByDate, cancelRefundByDate, walletShippingByOrderId,
  } = useMemo(() => {
    const rtoByDate: Record<string, number> = {};
    const refundByDate: Record<string, number> = {};
    const fwdByOrderId: Record<string, number> = {};
    for (const t of walletTx) {
      const date = toISTDate(t.txnDate);
      const amt = Math.abs(t.amount);
      if (t.category === "FORWARD_SHIPPING") {
        if (t.orderId) fwdByOrderId[t.orderId] = (fwdByOrderId[t.orderId] ?? 0) + amt;
      } else if (t.category === "RTO_SHIPPING") {
        rtoByDate[date] = (rtoByDate[date] ?? 0) + amt;
      } else if (t.category === "CANCEL_REFUND") {
        refundByDate[date] = (refundByDate[date] ?? 0) + amt;
      }
    }
    return {
      walletRtoShippingByDate: rtoByDate, cancelRefundByDate: refundByDate,
      walletShippingByOrderId: fwdByOrderId,
    };
  }, [walletTx]);

  const sumByDateInRange = (byDate: Record<string, number>) =>
    Object.entries(byDate).filter(([date]) => date >= startDate && date <= endDate).reduce((s, [, v]) => s + v, 0);

  // Per-order actual forward-shipping cost, keyed by Shopify order name — for
  // the daily/table/product-breakdown drill-downs, which are order-dated (not
  // event-dated like the headline lines). Falls back to the configured
  // per-SKU shipping estimate when no wallet row matched that order yet.
  const walletShippingByOrderName = useMemo(() => {
    const m: Record<string, number> = {};
    for (const s of shipments) {
      if (s.shopifyOrderName && s.trackingId && walletShippingByOrderId[s.trackingId] !== undefined) {
        m[s.shopifyOrderName] = walletShippingByOrderId[s.trackingId];
      }
    }
    return m;
  }, [shipments, walletShippingByOrderId]);

  // RTO order names — COD refused, no revenue collected
  const rtoOrderNames = useMemo(() => new Set(
    shipments.filter((s) => s.status === "rto" && s.shopifyOrderName).map((s) => s.shopifyOrderName!)
  ), [shipments]);

  // Active = not voided, not RTO (RTO = no money collected, COD refused)
  const activeOrders = filteredOrders.filter((o) => o.financialStatus !== "VOIDED" && !rtoOrderNames.has(o.name));
  // Revenue-side RTO set stays order-dated (an order's revenue is exposure at
  // creation time, independent of when the return event later lands).
  const rtoOrdersInRange = filteredOrders.filter((o) => rtoOrderNames.has(o.name));

  // Shipment delivery stats (all time, not date-filtered)
  const deliveredCount = shipments.filter((s) => s.status === "delivered").length;
  const rtoCount = shipments.filter((s) => s.status === "rto").length;
  const inTransitCount = shipments.filter((s) => !["delivered", "rto", "cancelled", "pending"].includes(s.status)).length;
  const totalTracked = shipments.length;
  const deliveryRate = totalTracked > 0 ? (deliveredCount / totalTracked) * 100 : null;
  const rtoRate = totalTracked > 0 ? (rtoCount / totalTracked) * 100 : null;
  const shipmentsWithCost = shipments.filter((s) => s.shippingCost !== null && s.shippingCost! > 0);
  const avgShippingCost = shipmentsWithCost.length > 0
    ? shipmentsWithCost.reduce((sum, s) => sum + s.shippingCost!, 0) / shipmentsWithCost.length
    : null;

  // Order counts for display only — Shopify's own aggregate (below) is the
  // dollar source of truth once available; these ad-hoc local sums are the
  // fallback when Shopify Analytics can't be reached.
  const cancelledRevenue = cancelledOrders.reduce((s, o) => s + o.totalPrice, 0);
  const rtoRevenue = rtoOrdersInRange.reduce((s, o) => s + o.totalPrice, 0); // COD refused — not collected

  // Revenue section — sourced from Shopify's own Analytics (ShopifyQL `FROM
  // sales`) when available, matching Shopify's "Gross sales"/"Net sales"
  // definitions exactly (pre-discount/pre-tax gross; ex-tax net). Our synced
  // Order table only stores the tax-inclusive order total with no per-line
  // price/discount/return breakdown, so it can't reproduce these definitions
  // — falls back to the old totalPrice-sum approximation only when Shopify
  // Analytics is unreachable (never mixes the two sources for the same figure,
  // to avoid double-counting or dropping tax).
  // GST/Taxes line: NOT Shopify's real embedded tax (that reflects the ~18%
  // rate actually itemized on invoices) — Zyvor remits under the 3% GST
  // composition scheme, so this line is deliberately a flat gstRate% of
  // Net Revenue, independent of whatever Shopify's own tax figure says.
  // Informational only — doesn't feed back into netRevenue or COGS/margin math.
  const gstRate = PNL_GST_RATE_BY_BRAND[store] ?? GST_RATE;
  const fallbackGrossRevenue = filteredOrders.reduce((s, o) => s + o.totalPrice, 0);

  const grossRevenue = salesAnalytics ? salesAnalytics.grossSales : fallbackGrossRevenue;
  const discountsInRange = salesAnalytics ? salesAnalytics.discounts : 0; // negative
  const reversalsInRange = salesAnalytics ? salesAnalytics.returns : -(cancelledRevenue + rtoRevenue); // negative
  const netRevenue = salesAnalytics ? salesAnalytics.netSales : (fallbackGrossRevenue - cancelledRevenue - rtoRevenue); // ex-GST — the base for all COGS/margin math below
  const gstCollected = netRevenue * gstRate;
  const totalSalesInRange = netRevenue + gstCollected;

  // Passbook-derived lines — filter on txnDate (event-dated, intentional; see
  // "Accrual-basis" subtitle below).
  const cancelRefundInRange = sumByDateInRange(cancelRefundByDate);

  // "Shimozo Wallet Deduction" — the ONLY line in Variable Operating Costs.
  // Whitelist exactly these 2 narrations (case-insensitive, trimmed); every
  // other wallet narration (CANCEL_REFUND, OTHER) is excluded from this line
  // by design. Built directly off raw narration text, not the derived
  // category field, per spec.
  const SHIMOZO_WALLET_NARRATIONS = new Set(["order shipping amount deducted", "order rto amount deducted"]);
  const shimozoWalletDeductionByDate = useMemo(() => {
    const byDate: Record<string, number> = {};
    for (const t of walletTx) {
      const norm = (t.narration || "").trim().toLowerCase();
      if (!SHIMOZO_WALLET_NARRATIONS.has(norm)) continue;
      const date = toISTDate(t.txnDate);
      byDate[date] = (byDate[date] ?? 0) + t.amount; // signed — debits negative
    }
    return byDate;
  }, [walletTx]);
  // sum is negative (net debits) — negate for a positive deduction magnitude
  const shimozoWalletDeductionInRange = -sumByDateInRange(shimozoWalletDeductionByDate);

  const productCost = activeOrders.reduce((s, o) => s + calcOrderCosts(o).productCost, 0);
  const transport = activeOrders.reduce((s, o) => s + calcOrderCosts(o).transport, 0);
  const packaging = activeOrders.reduce((s, o) => s + calcOrderCosts(o).packaging, 0);

  const TXN_FEE_RATE = 0.035; // 3.5% of order value (gross, inc-GST — same base as before), charged per order
  const transactionFees = activeOrders.reduce((s, o) => s + o.totalPrice * TXN_FEE_RATE, 0);

  const totalCOGS = productCost + transport + packaging;
  const grossProfitAfterCOGS = netRevenue - totalCOGS;

  // Variable Operating Costs = Shimozo Wallet Deduction only.
  const contributionMargin = grossProfitAfterCOGS - shimozoWalletDeductionInRange;

  const unmatchedProductCosts = useMemo(
    () => findUnmatchedProductCosts(store, productCosts, activeOrders),
    [store, productCosts, activeOrders]
  );

  // RTO Deductions — REAL deductions (feed Net Profit), distinct from Sales
  // Reversals in the Revenue section above (Shopify-side cancellations/
  // returns — a different event from a Shipmozo shipment physically
  // returning; not a double-count).
  //
  // SINGLE SOURCE OF TRUTH: the passbook. Supersedes ALL prior RTO detection
  // (status="rto", rtoDelivered, rto_awb_number) and dating (statusUpdatedAt,
  // wallet-as-fallback) logic — an order is RTO in a period if and only if it
  // has an "Order RTO amount Deducted" WalletTransaction row dated in that
  // period. Delivered vs in-transit is no longer tracked or relevant here.
  //
  // Refund netting: "Order Rto Amount Refund" rows (exact narration, verified
  // live 2026-08-17 — 1 such row exists for Zyvor, fully offsetting its
  // matching deduction) net against the deducted amount per orderId; if the
  // net charge is <= 0 (fully refunded) the order is dropped from the RTO set
  // entirely, not just zeroed.
  // Dedupe: multiple "Order RTO amount Deducted" rows for the same orderId
  // count once, dated by the earliest row (verified live: 0 duplicates exist
  // today, but the guard stays since the passbook doesn't promise uniqueness).
  //
  // Join path: WalletTransaction.orderId (Shipmozo, e.g. "55063GR1030") →
  // Shipment.trackingId (= Shipment.orderId) → Shipment.shopifyOrderName →
  // Order.name. No Order table field stores the Shipmozo orderId directly.
  const {
    rtoCountByDateMap, rtoPackagingByDateMap, rtoRevenueReversalByDateMap,
    rtoRevenueReversalWarnings, rtoRefundedOrderCount, rtoDroppedByNettingCount, rtoDuplicateOrderCount,
    rtoProductCostByDateMap, rtoProductCostMatchedByDateMap, rtoProductCostUnmatchedByDateMap,
    rtoProductCostWarnings,
  } = useMemo(() => {
    const RTO_DEDUCTED_NARRATION = "order rto amount deducted";
    const RTO_REFUND_NARRATION = "order rto amount refund";

    // Step 1: "Order RTO amount Deducted" rows, grouped by Shipmozo orderId —
    // total deducted magnitude, row count (for dedupe reporting), earliest date.
    const deductedByOrderId = new Map<string, { totalDeducted: number; rowCount: number; earliestDate: string }>();
    for (const t of walletTx) {
      if ((t.narration ?? "").trim().toLowerCase() !== RTO_DEDUCTED_NARRATION || !t.orderId) continue;
      const date = toISTDate(t.txnDate);
      const mag = Math.abs(t.amount);
      const existing = deductedByOrderId.get(t.orderId);
      if (existing) {
        existing.totalDeducted += mag;
        existing.rowCount += 1;
        if (date < existing.earliestDate) existing.earliestDate = date;
      } else {
        deductedByOrderId.set(t.orderId, { totalDeducted: mag, rowCount: 1, earliestDate: date });
      }
    }
    let duplicateOrderCount = 0;
    for (const v of deductedByOrderId.values()) if (v.rowCount > 1) duplicateOrderCount++;

    // Step 2: refund netting.
    const refundedByOrderId = new Map<string, number>();
    for (const t of walletTx) {
      if ((t.narration ?? "").trim().toLowerCase() !== RTO_REFUND_NARRATION || !t.orderId) continue;
      refundedByOrderId.set(t.orderId, (refundedByOrderId.get(t.orderId) ?? 0) + Math.abs(t.amount));
    }
    let refundedOrderCount = 0, droppedByNettingCount = 0;
    const rtoOrderIds: { trackingId: string; eventDate: string }[] = [];
    for (const [trackingId, info] of deductedByOrderId) {
      const refunded = refundedByOrderId.get(trackingId) ?? 0;
      if (refunded > 0) {
        refundedOrderCount++;
        if (info.totalDeducted - refunded <= 0) { droppedByNettingCount++; continue; }
      }
      rtoOrderIds.push({ trackingId, eventDate: info.earliestDate });
    }

    // Step 3: Shipmozo orderId → Shopify order name, then → Order row.
    const shopifyNameByTrackingId = new Map(
      shipments.filter((s) => s.trackingId && s.shopifyOrderName).map((s) => [s.trackingId as string, s.shopifyOrderName as string])
    );

    const countByDate: Record<string, number> = {};
    const pkgByDate: Record<string, number> = {};
    const revByDate: Record<string, number> = {};
    const warnings: { shopifyOrderName: string; awb: string | null; reason: string }[] = [];
    // RTO Product Cost Received — same fixed productId-first join as the COGS
    // Product Cost line (makeLineMatcher); title-substring only as last
    // resort, never a loose default. Unresolved line items (no ProductCost
    // row, or a row with product=0) contribute ₹0 and surface in
    // rtoProductCostWarnings — never silently folded into the total.
    const findLineItemCost = makeLineMatcher(productCosts);
    const productCostByDate: Record<string, number> = {};
    const productCostMatchedByDate: Record<string, number> = {};
    const productCostUnmatchedByDate: Record<string, number> = {};
    const productCostWarnings: { shopifyOrderName: string; awb: string | null; reason: string }[] = [];

    for (const { trackingId, eventDate } of rtoOrderIds) {
      countByDate[eventDate] = (countByDate[eventDate] ?? 0) + 1;
      pkgByDate[eventDate] = (pkgByDate[eventDate] ?? 0) + RTO_PACKAGING_COST;

      const shopifyName = shopifyNameByTrackingId.get(trackingId);
      const order = shopifyName ? orderByName.get(shopifyName) : undefined;
      if (!order) {
        // No linked Order row at all — e.g. a Shimozo Custom-channel order
        // placed directly (never synced from Shopify). Still a real RTO,
        // just nothing to read a selling price or line items from, so both
        // figures fall back to the flat estimate instead of ₹0. Order still
        // surfaces in both warning lists so it stays visible, not hidden.
        warnings.push({ shopifyOrderName: shopifyName ?? trackingId, awb: null, reason: `no matching Order row — using fallback ₹${RTO_FALLBACK_SELLING_PRICE}` });
        productCostWarnings.push({ shopifyOrderName: shopifyName ?? trackingId, awb: null, reason: `no matching Order row — using fallback ₹${RTO_FALLBACK_PRODUCT_COST}` });
        revByDate[eventDate] = (revByDate[eventDate] ?? 0) + RTO_FALLBACK_SELLING_PRICE;
        productCostByDate[eventDate] = (productCostByDate[eventDate] ?? 0) + RTO_FALLBACK_PRODUCT_COST;
        productCostUnmatchedByDate[eventDate] = (productCostUnmatchedByDate[eventDate] ?? 0) + 1;
        continue;
      }
      if (!order.totalPrice || order.totalPrice <= 0) {
        warnings.push({ shopifyOrderName: shopifyName!, awb: null, reason: `Order.totalPrice is null/0 — using fallback ₹${RTO_FALLBACK_SELLING_PRICE}` });
        revByDate[eventDate] = (revByDate[eventDate] ?? 0) + RTO_FALLBACK_SELLING_PRICE;
      } else {
        revByDate[eventDate] = (revByDate[eventDate] ?? 0) + order.totalPrice;
      }

      let orderProductCost = 0;
      let unresolved = !order.lineItems || order.lineItems.length === 0;
      let reason = unresolved ? "order has no line items" : "";
      for (const li of order.lineItems ?? []) {
        const entry = findLineItemCost(li);
        const q = li.quantity || 1;
        if (!entry) { unresolved = true; reason = `no saved ProductCost for "${li.title}"`; continue; }
        if (entry.product <= 0) { unresolved = true; reason = `ProductCost.product is ₹0 for "${li.title}"`; continue; }
        orderProductCost += entry.product * q;
      }
      if (unresolved) {
        // Real cost lookup came back empty — commonly a since-discontinued
        // product with no ProductCost row left. Flat fallback instead of
        // ₹0/partial; order still listed below so a genuinely-missing cost
        // on a still-ACTIVE product stays visible and fixable in Settings.
        orderProductCost = RTO_FALLBACK_PRODUCT_COST;
        productCostWarnings.push({ shopifyOrderName: shopifyName!, awb: null, reason: `${reason} — using fallback ₹${RTO_FALLBACK_PRODUCT_COST}` });
        productCostUnmatchedByDate[eventDate] = (productCostUnmatchedByDate[eventDate] ?? 0) + 1;
      } else {
        productCostMatchedByDate[eventDate] = (productCostMatchedByDate[eventDate] ?? 0) + 1;
      }
      productCostByDate[eventDate] = (productCostByDate[eventDate] ?? 0) + orderProductCost;
    }
    return {
      rtoCountByDateMap: countByDate,
      rtoPackagingByDateMap: pkgByDate,
      rtoRevenueReversalByDateMap: revByDate,
      rtoRevenueReversalWarnings: warnings,
      rtoRefundedOrderCount: refundedOrderCount,
      rtoDroppedByNettingCount: droppedByNettingCount,
      rtoDuplicateOrderCount: duplicateOrderCount,
      rtoProductCostByDateMap: productCostByDate,
      rtoProductCostMatchedByDateMap: productCostMatchedByDate,
      rtoProductCostUnmatchedByDateMap: productCostUnmatchedByDate,
      rtoProductCostWarnings: productCostWarnings,
    };
  }, [walletTx, shipments, orderByName, productCosts]);

  const rtoOrderCount = sumByDateInRange(rtoCountByDateMap);
  const rtoPackagingInRange = sumByDateInRange(rtoPackagingByDateMap);
  const rtoRevenueReversalInRange = sumByDateInRange(rtoRevenueReversalByDateMap);
  const rtoProductCostReceivedInRange = sumByDateInRange(rtoProductCostByDateMap);
  const rtoProductCostMatchedInRange = sumByDateInRange(rtoProductCostMatchedByDateMap);
  const rtoProductCostUnmatchedInRange = sumByDateInRange(rtoProductCostUnmatchedByDateMap);

  // Transaction Fees & Refunds — the non-RTO items that used to live in
  // "Other Order Costs" before that section narrowed to RTO-only deductions.
  const transactionFeesNet = -transactionFees + cancelRefundInRange;
  const profitAfterFees = contributionMargin + transactionFeesNet;

  // RTO Deductions subtotal.
  const rtoDeductionsNet = rtoPackagingInRange + rtoProductCostReceivedInRange - rtoRevenueReversalInRange;
  const profitAfterRtoDeductions = profitAfterFees + rtoDeductionsNet;

  const metaSpend = filteredDaily.reduce((s, d) => s + d.metaSpend, 0);

  const totalDays = filteredDaily.length || 1;
  const [sy, sm] = startDate.split("-").map(Number);
  const daysInMonth = new Date(sy, sm, 0).getDate();

  const goKwikEngageProrated = (adExtras.goKwikEngage / daysInMonth) * totalDays;
  const totalAdSpend = metaSpend + goKwikEngageProrated;
  const grossProfitAfterAds = profitAfterRtoDeductions - totalAdSpend;

  const rentalProrated = (rental.total / daysInMonth) * totalDays;
  const personalProrated = (personal.total / daysInMonth) * totalDays;
  const aiModelsProrated = (aiModels.total / daysInMonth) * totalDays;

  const netProfit = grossProfitAfterAds - rentalProrated - aiModelsProrated;
  const netMargin = netRevenue > 0 ? (netProfit / netRevenue) * 100 : 0;
  const grossAdMargin = netRevenue > 0 ? (grossProfitAfterAds / netRevenue) * 100 : 0;

  const totalOrders = activeOrders.length;
  const totalQuantity = activeOrders.reduce((s, o) => s + o.lineItemCount, 0);
  const realCPP = totalQuantity > 0 ? metaSpend / totalQuantity : 0;
  const realROAS = metaSpend > 0 ? netRevenue / metaSpend : 0;

  const spendByDate = Object.fromEntries(filteredDaily.map((d) => [d.date, d.metaSpend]));
  const ordersByDate: Record<string, ShopifyOrder[]> = {};
  activeOrders.forEach((o) => {
    const d = toISTDate(o.createdAt);
    if (!ordersByDate[d]) ordersByDate[d] = [];
    ordersByDate[d].push(o);
  });
  const chartData = filteredDaily.map((d) => {
    const dayOrders = ordersByDate[d.date] ?? [];
    const dayRevenue = dayOrders.reduce((s, o) => s + o.totalPrice, 0); // activeOrders only (no VOIDED/RTO)
    const dayCOGS = dayOrders.reduce((s, o) => {
      const c = calcOrderCosts(o);
      const actualShipping = walletShippingByOrderName[o.name] ?? c.shipping;
      return s + c.productCost + c.transport + c.packaging + actualShipping + o.totalPrice * TXN_FEE_RATE;
    }, 0);
    const dayRtoShipping = walletRtoShippingByDate[d.date] ?? 0;
    const dayRtoPackaging = rtoPackagingByDateMap[d.date] ?? 0;
    // Note: dayRevenue (above) already excludes RTO'd orders entirely (built
    // from activeOrders), unlike the top Income Statement's Net Revenue
    // (Shopify aggregate, includes them pre-reversal) — so RTO Revenue
    // Reversal isn't subtracted here too, that revenue was never added in
    // the first place at this daily granularity.
    const dayCancelRefund = cancelRefundByDate[d.date] ?? 0;
    const dayAdSpend = (spendByDate[d.date] ?? 0) + adExtras.goKwikEngage / daysInMonth;
    const dayRental = rental.total / daysInMonth;
    const dayAI = aiModels.total / daysInMonth;
    const dayProfit = dayRevenue - dayCOGS - dayRtoShipping + dayRtoPackaging + dayCancelRefund - dayAdSpend - dayRental - dayAI;
    return { label: fmtDate(d.date, { day: "2-digit", month: "short" }), profit: Math.round(dayProfit), revenue: dayRevenue };
  });

  const chartInterval = Math.max(0, Math.floor(filteredDaily.length / 7));

  if (loading) {
    return <div style={{ padding: "40px 28px", color: "#8a94aa", fontSize: "14px" }}>Loading P&L data…</div>;
  }

  return (
    <div style={{ padding: "24px 28px", maxWidth: "1200px", margin: "0 auto" }}>
      {/* Header + Range Filter */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>P&L Statement</h1>
          <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "3px" }}>
            {startDate === endDate ? startDate : `${startDate} → ${endDate}`}
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <DateRangePicker defaultPreset="month" onChange={handleRangeChange} />
          <button
            onClick={() => fetchData(startDate, endDate)}
            style={{
              padding: "7px 14px", borderRadius: "8px", border: "1px solid #4a54e1",
              background: "rgba(74, 84, 225,0.12)", color: "#4a54e1", fontSize: "12px",
              fontWeight: 600, cursor: "pointer", whiteSpace: "nowrap",
            }}
          >
            Load Range
          </button>
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
        {/* ── Wallet Balance (live, account-level) ── */}
        {walletBalance && (
          <div className="grid-stack-mobile" style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden", display: "grid", gridTemplateColumns: "repeat(3, 1fr)" }}>
            {[
              { label: "Shipmozo Wallet Balance", value: walletBalance.balance, color: "#101a33" },
              { label: "Total Credit (lifetime)", value: walletBalance.totalCredit, color: "#0f9960" },
              { label: "Total Debit (lifetime)", value: walletBalance.totalDebit, color: "#dc2f4a" },
            ].map(({ label, value, color }, i) => (
              <div key={label} style={{ padding: "16px 20px", borderRight: i < 2 ? "1px solid #e6e9f1" : undefined }}>
                <div style={{ fontSize: "11px", color: "#8a94aa", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>{label}</div>
                <div style={{ fontSize: "20px", fontWeight: 800, color, marginTop: "6px" }}>{inr(value)}</div>
              </div>
            ))}
          </div>
        )}

        {/* ── Missing product-cost warning ── */}
        {unmatchedProductCosts.length > 0 && (
          <div style={{ background: "rgba(220, 47, 74,0.08)", border: "1px solid #dc2f4a", borderRadius: "12px", padding: "14px 18px" }}>
            <div style={{ fontSize: "13px", fontWeight: 700, color: "#dc2f4a" }}>
              {unmatchedProductCosts.length} product{unmatchedProductCosts.length > 1 ? "s" : ""} with no saved cost — Product Cost line is undercounted
            </div>
            <div style={{ fontSize: "11px", color: "#4a5670", marginTop: "4px" }}>
              These line items contributed ₹0 to Product Cost (no ProductCost row matched by productId or title). Set costs in Settings → Product Costs.
            </div>
            <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "3px" }}>
              {unmatchedProductCosts.slice(0, 8).map((u) => (
                <div key={u.productId ?? u.title} style={{ fontSize: "12px", color: "#101a33", display: "flex", justifyContent: "space-between" }}>
                  <span>{u.title} {u.productId ? <span style={{ color: "#8a94aa", fontFamily: "monospace" }}>({u.productId})</span> : <span style={{ color: "#8a94aa" }}>(no productId — pre-fix order)</span>}</span>
                  <span style={{ color: "#4a5670" }}>{u.orderCount} order{u.orderCount > 1 ? "s" : ""}, {inr(u.revenue)} exposure</span>
                </div>
              ))}
              {unmatchedProductCosts.length > 8 && (
                <div style={{ fontSize: "11px", color: "#8a94aa" }}>+{unmatchedProductCosts.length - 8} more</div>
              )}
            </div>
          </div>
        )}

        {/* ── P&L Statement ── */}
        <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
          <div style={{ padding: "16px 24px", borderBottom: "1px solid #e6e9f1" }}>
            <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>Income Statement</div>
            <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>
              Revenue: Shopify Analytics (Gross Sales, ex-GST) · COGS: accrual, order-dated · Shipping/RTO/Refunds: actual wallet ledger, event-dated (txnDate) · other variable costs use SKU defaults
            </div>
          </div>

          <SectionHeader title="Revenue" />
          <PnLRow label={salesAnalytics ? "Gross Sales (Shopify, ex-GST)" : "Gross Revenue (inc. GST, estimate)"} value={grossRevenue} indent={1} muted />
          {discountsInRange !== 0 && <PnLRow label="Discounts" value={discountsInRange} indent={1} muted />}
          {reversalsInRange !== 0 && (
            <PnLRow
              label={salesAnalytics ? "Sales Reversals (cancellations/returns)" : `Cancelled/RTO (${cancelledOrders.length + rtoOrdersInRange.length} orders)`}
              value={reversalsInRange}
              indent={1}
              muted
              pctOfGross={grossRevenue > 0 ? (Math.abs(reversalsInRange) / grossRevenue) * 100 : null}
            />
          )}
          <PnLRow label="Net Revenue (ex-GST)" value={netRevenue} bold separator />
          <PnLRow label={`GST / Taxes (${(gstRate * 100).toFixed(0)}% composition rate, informational)`} value={gstCollected} indent={1} muted />
          <PnLRow label="Total Sales (inc. GST, informational)" value={totalSalesInRange} indent={1} muted />

          <SectionHeader title="Cost of Goods Sold" />
          <PnLRow label="Product Cost" value={-productCost} indent={1} muted />
          <PnLRow label="Transport" value={-transport} indent={1} muted />
          <PnLRow label="Packaging" value={-packaging} indent={1} muted />
          <PnLRow label="Gross Profit after COGS" value={grossProfitAfterCOGS} bold separator />

          <SectionHeader title="Variable Operating Costs" />
          <PnLRow label="Shimozo Wallet Deduction" value={-shimozoWalletDeductionInRange} indent={1} muted />
          <PnLRow label="Contribution Margin" value={contributionMargin} bold separator />

          <SectionHeader title="Transaction Fees & Refunds" />
          <PnLRow label="Transaction Fees (3.5% of order value)" value={-transactionFees} indent={1} muted />
          {cancelRefundInRange > 0 && <PnLRow label="Refunds / Credits (actual — wallet)" value={cancelRefundInRange} indent={1} muted />}
          <PnLRow label="Profit after Fees" value={profitAfterFees} bold separator />

          <SectionHeader title="RTO Deductions" />
          <div style={{ padding: "0 24px 6px", fontSize: "10px", color: "#8a94aa" }}>
            100% passbook-event-dated ("Order RTO amount Deducted" txnDate) — delivered vs in-transit is not a factor. {rtoRefundedOrderCount} order{rtoRefundedOrderCount === 1 ? "" : "s"} had an RTO refund ({rtoDroppedByNettingCount} dropped, fully netted to zero); {rtoDuplicateOrderCount} order{rtoDuplicateOrderCount === 1 ? "" : "s"} had duplicate deduction rows (deduped, earliest date used).
          </div>
          <PnLRow label={`RTO Packaging (+₹${RTO_PACKAGING_COST}/order × ${rtoOrderCount} orders, passbook-dated)`} value={rtoPackagingInRange} indent={1} muted />
          <PnLRow
            label={`RTO Revenue Reversal (Order.totalPrice, ${rtoOrderCount} orders, passbook-dated)`}
            value={-rtoRevenueReversalInRange}
            indent={1}
            muted
            pctOfGross={grossRevenue > 0 ? (Math.abs(rtoRevenueReversalInRange) / grossRevenue) * 100 : null}
          />
          <PnLRow label={`RTO Product Cost Received (saved cost, ${rtoProductCostMatchedInRange}/${rtoProductCostMatchedInRange + rtoProductCostUnmatchedInRange} orders matched)`} value={rtoProductCostReceivedInRange} indent={1} muted />
          <PnLRow label="Profit after RTO Deductions" value={profitAfterRtoDeductions} bold separator />

          <SectionHeader title="Advertising" />
          <PnLRow label="Meta Ad Spend" value={-metaSpend} indent={1} muted />
          <PnLRow label="GoKwik-Engage" value={-goKwikEngageProrated} indent={1} muted />
          <PnLRow label="Real CPP" value={realCPP > 0 ? `₹${Math.round(realCPP).toLocaleString("en-IN")}/unit` : "—"} indent={1} muted />
          <PnLRow label="Real ROAS" value={realROAS > 0 ? `${realROAS.toFixed(2)}x` : "—"} indent={1} muted />
          <PnLRow label={`Gross Profit after Ads  (${pct(grossAdMargin)} margin)`} value={grossProfitAfterAds} bold accent separator />

          <SectionHeader title="Rental (Pro-rated)" />
          <PnLRow label="Warehouse Rent" value={-(rental.warehouseRent / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Platform Fees" value={-(rental.platformFees / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Total Rental (pro-rated)" value={-rentalProrated} bold separator />

          <SectionHeader title="AI Models (Pro-rated)" />
          <PnLRow label="Claude" value={-(aiModels.claude / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Gemini" value={-(aiModels.gemini / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="ChatGPT" value={-(aiModels.chatgpt / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Total AI Models (pro-rated)" value={-aiModelsProrated} bold separator />

          <div style={{ padding: "16px 24px", background: netProfit >= 0 ? "rgba(15, 153, 96,0.05)" : "rgba(220, 47, 74,0.05)", borderTop: "2px solid " + (netProfit >= 0 ? "#0f9960" : "#dc2f4a") }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: "15px", fontWeight: 700, color: "#101a33" }}>NET PROFIT</span>
              <div style={{ textAlign: "right" }}>
                <span style={{ fontSize: "22px", fontWeight: 800, color: netProfit >= 0 ? "#0f9960" : "#dc2f4a" }}>
                  {netProfit >= 0 ? "+" : ""}{inr(netProfit)}
                </span>
                <span style={{ fontSize: "13px", color: "#4a5670", marginLeft: "8px" }}>({pct(netMargin)} margin)</span>
              </div>
            </div>
          </div>

          <SectionHeader title="Fixed Costs — Personal (not deducted from Net Profit)" />
          <PnLRow label="Personal Rent" value={-(personal.personalRent / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Maid" value={-(personal.maid / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Electricity" value={-(personal.electricity / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Food & Other" value={-(personal.foodOther / daysInMonth * totalDays)} indent={1} muted />
          <PnLRow label="Total Personal (pro-rated)" value={-personalProrated} bold separator />
        </div>

        {/* ── RTO orders with no usable selling price — fallback ₹700 applied ── */}
        {rtoRevenueReversalWarnings.length > 0 && (
          <div style={{ background: "rgba(245,158,11,0.08)", border: "1px solid #b45309", borderRadius: "12px", padding: "14px 18px" }}>
            <div style={{ fontSize: "13px", fontWeight: 700, color: "#b45309" }}>
              {rtoRevenueReversalWarnings.length} RTO order{rtoRevenueReversalWarnings.length > 1 ? "s" : ""} using fallback ₹{RTO_FALLBACK_SELLING_PRICE} selling price (no linked order / no saved price)
            </div>
            <div style={{ fontSize: "11px", color: "#4a5670", marginTop: "4px" }}>
              No linked Order row or Order.totalPrice is null/0 (typically Shimozo Custom-channel orders with no Shopify order behind them) — RTO Revenue Reversal uses a flat ₹{RTO_FALLBACK_SELLING_PRICE} estimate for these instead of ₹0. Listed so any new case can be checked.
            </div>
            <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "3px" }}>
              {rtoRevenueReversalWarnings.slice(0, 8).map((w, i) => (
                <div key={`${w.shopifyOrderName}-${i}`} style={{ fontSize: "12px", color: "#101a33", display: "flex", justifyContent: "space-between" }}>
                  <span>{w.shopifyOrderName} {w.awb ? <span style={{ color: "#8a94aa", fontFamily: "monospace" }}>(AWB {w.awb})</span> : null}</span>
                  <span style={{ color: "#4a5670" }}>{w.reason}</span>
                </div>
              ))}
              {rtoRevenueReversalWarnings.length > 8 && (
                <div style={{ fontSize: "11px", color: "#8a94aa" }}>+{rtoRevenueReversalWarnings.length - 8} more</div>
              )}
            </div>
          </div>
        )}

        {/* ── RTO orders with no saved product cost (join by productId, title as last resort) — fallback ₹90 applied ── */}
        {rtoProductCostWarnings.length > 0 && (
          <div style={{ background: "rgba(245,158,11,0.08)", border: "1px solid #b45309", borderRadius: "12px", padding: "14px 18px" }}>
            <div style={{ fontSize: "13px", fontWeight: 700, color: "#b45309" }}>
              {rtoProductCostWarnings.length} RTO order{rtoProductCostWarnings.length > 1 ? "s" : ""} using fallback ₹{RTO_FALLBACK_PRODUCT_COST} product cost (no linked order / no saved cost)
            </div>
            <div style={{ fontSize: "11px", color: "#4a5670", marginTop: "4px" }}>
              No ProductCost row matched by productId/title (or a matched row has product=₹0) — RTO Product Cost Received uses a flat ₹{RTO_FALLBACK_PRODUCT_COST} estimate for these instead of ₹0. If one of these is still an ACTIVE product (not discontinued), set its real cost in Settings → Product Costs.
            </div>
            <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "3px" }}>
              {rtoProductCostWarnings.slice(0, 8).map((w, i) => (
                <div key={`${w.shopifyOrderName}-${i}`} style={{ fontSize: "12px", color: "#101a33", display: "flex", justifyContent: "space-between" }}>
                  <span>{w.shopifyOrderName} {w.awb ? <span style={{ color: "#8a94aa", fontFamily: "monospace" }}>(AWB {w.awb})</span> : null}</span>
                  <span style={{ color: "#4a5670" }}>{w.reason}</span>
                </div>
              ))}
              {rtoProductCostWarnings.length > 8 && (
                <div style={{ fontSize: "11px", color: "#8a94aa" }}>+{rtoProductCostWarnings.length - 8} more</div>
              )}
            </div>
          </div>
        )}

        {/* ── Daily Profit Chart ── */}
        <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
          <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1" }}>
            <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>Daily Net Profit / Loss</div>
            <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>After all costs including fixed cost daily share</div>
          </div>
          <div style={{ padding: "16px" }}>
            <ResponsiveContainer width="100%" height={220}>
              <BarChart data={chartData} margin={{ top: 4, right: 4, bottom: 4, left: 10 }}>
                <CartesianGrid stroke="#eef0f5" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} interval={chartInterval} />
                <YAxis tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} tickFormatter={(v) => inrK(v)} width={55} />
                <Tooltip
                  contentStyle={{ background: "#ffffff", border: "1px solid #d6dbe6", borderRadius: "8px", fontSize: "12px" }}
                  formatter={(v) => [inr(Number(v)), "Profit"]}
                />
                <ReferenceLine y={0} stroke="#d6dbe6" strokeWidth={1.5} />
                <Bar dataKey="profit" name="Daily Profit" radius={[4, 4, 0, 0]}>
                  {chartData.map((entry, index) => (
                    <Cell key={index} fill={entry.profit >= 0 ? "#0f9960" : "#dc2f4a"} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* ── Daily Breakdown Table ── */}
        <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
          <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1" }}>
            <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>Daily Breakdown</div>
          </div>
          <div style={{ overflowX: "auto", maxHeight: "400px", overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead style={{ position: "sticky", top: 0, background: "#ffffff", zIndex: 10 }}>
                <tr>
                  {["Date", "Orders", "Revenue", "Ad Spend", "Var. Costs", "ROAS", "Day Profit"].map((h) => (
                    <th key={h} style={{ textAlign: "left", padding: "10px 14px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#8a94aa", borderBottom: "1px solid #e6e9f1", whiteSpace: "nowrap" }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {[...filteredDaily].reverse().map((d) => {
                  const dayOrders = ordersByDate[d.date] ?? [];
                  const dayRevenue = dayOrders.reduce((s, o) => s + o.totalPrice, 0);
                  const dayCOGS = dayOrders.reduce((s, o) => {
                    const c = calcOrderCosts(o);
                    const actualShipping = walletShippingByOrderName[o.name] ?? c.shipping;
                    return s + c.productCost + c.transport + c.packaging + actualShipping + o.totalPrice * TXN_FEE_RATE;
                  }, 0);
                  const dayRtoShipping = walletRtoShippingByDate[d.date] ?? 0;
                  const dayRtoPackaging = rtoPackagingByDateMap[d.date] ?? 0;
                  const dayCancelRefund = cancelRefundByDate[d.date] ?? 0;
                  const dayAdSpend = (spendByDate[d.date] ?? 0) + adExtras.goKwikEngage / daysInMonth;
                  const dayRental = rental.total / daysInMonth;
                  const dayAI = aiModels.total / daysInMonth;
                  const dayProfit = dayRevenue - dayCOGS - dayRtoShipping + dayRtoPackaging + dayCancelRefund - dayAdSpend - dayRental - dayAI;
                  const dayROAS = dayAdSpend > 0 ? dayRevenue / dayAdSpend : 0;
                  const dayVarCosts = dayCOGS + dayRtoShipping - dayRtoPackaging - dayCancelRefund;
                  return (
                    <tr key={d.date} style={{ borderBottom: "1px solid #e6e9f1" }}>
                      <td style={{ padding: "11px 14px", fontSize: "13px", fontWeight: 500, color: "#101a33", whiteSpace: "nowrap" }}>
                        {fmtDate(d.date, { day: "2-digit", month: "short" })}
                      </td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", color: "#4a5670" }}>{dayOrders.length}</td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{dayRevenue > 0 ? inr(dayRevenue) : "—"}</td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", color: "#b45309" }}>{dayAdSpend > 0 ? inr(dayAdSpend) : "—"}</td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", color: "#4a5670" }}>{dayVarCosts > 0 ? inr(dayVarCosts) : "—"}</td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", color: dayROAS >= 3 ? "#0f9960" : "#4a5670" }}>
                        {dayROAS > 0 ? `${dayROAS.toFixed(2)}x` : "—"}
                      </td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", fontWeight: 700, color: dayProfit >= 0 ? "#0f9960" : "#dc2f4a", whiteSpace: "nowrap" }}>
                        {dayRevenue > 0 || dayAdSpend > 0 ? `${dayProfit >= 0 ? "+" : ""}${inr(dayProfit)}` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* ── Delivery Metrics ── */}
        <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
          <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <div>
              <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>Delivery Status (Shipmozo)</div>
              <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>
                {totalTracked > 0 ? `${totalTracked} shipments tracked` : "No shipments tracked yet — add order IDs below"}
              </div>
            </div>
            <button
              onClick={handleSync}
              disabled={syncing || totalTracked === 0}
              style={{
                padding: "7px 14px", borderRadius: "8px", border: "1px solid #d6dbe6",
                background: syncing ? "#ffffff" : "#e6e9f1", color: syncing ? "#8a94aa" : "#101a33",
                fontSize: "12px", cursor: syncing || totalTracked === 0 ? "not-allowed" : "pointer",
              }}
            >
              {syncing ? "Syncing…" : "Sync from Shipmozo"}
            </button>
          </div>

          {totalTracked > 0 && (
            <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "0", borderBottom: "1px solid #e6e9f1" }}>
              {[
                { label: "Delivered", value: deliveredCount, color: "#0f9960", rate: deliveryRate, sub: null },
                { label: "RTO", value: rtoCount, color: "#dc2f4a", rate: rtoRate, sub: null },
                { label: "In Transit", value: inTransitCount, color: "#b45309", rate: null, sub: null },
                { label: "Avg Ship Cost", value: avgShippingCost !== null ? inr(avgShippingCost) : "—", color: avgShippingCost !== null ? "#101a33" : "#8a94aa", rate: null, sub: `${shipmentsWithCost.length} orders` },
              ].map(({ label, value, color, rate, sub }, i) => (
                <div key={label} style={{
                  padding: "18px 20px",
                  borderRight: i < 3 ? "1px solid #e6e9f1" : undefined,
                }}>
                  <div style={{ fontSize: "11px", color: "#8a94aa", fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.06em" }}>{label}</div>
                  <div style={{ fontSize: "24px", fontWeight: 800, color, marginTop: "6px" }}>{value}</div>
                  {rate !== null && (
                    <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "3px" }}>{pct(rate)} of total</div>
                  )}
                  {sub !== null && (
                    <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "3px" }}>{sub}</div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Shipment list */}
          <ShipmentList shipments={shipments} onDelete={handleDeleteShipment} />

          {/* Add new shipment */}
          <div style={{ padding: "14px 18px", borderTop: "1px solid #e6e9f1", display: "flex", gap: "8px", alignItems: "center" }}>
            <input
              value={newOrderId}
              onChange={(e) => setNewOrderId(e.target.value)}
              placeholder="Shipmozo Order ID"
              style={{ flex: 2, padding: "7px 12px", borderRadius: "6px", border: "1px solid #d6dbe6", background: "#ffffff", color: "#101a33", fontSize: "12px" }}
            />
            <input
              value={newOrderName}
              onChange={(e) => setNewOrderName(e.target.value)}
              placeholder="Shopify Order # (optional, e.g. #1001)"
              style={{ flex: 1, padding: "7px 12px", borderRadius: "6px", border: "1px solid #d6dbe6", background: "#ffffff", color: "#101a33", fontSize: "12px" }}
            />
            <button
              onClick={handleAddShipment}
              disabled={!newOrderId.trim()}
              style={{
                padding: "7px 16px", borderRadius: "6px", border: "none",
                background: newOrderId.trim() ? "#4a54e1" : "#d6dbe6",
                color: newOrderId.trim() ? "#ffffff" : "#8a94aa",
                fontSize: "12px", fontWeight: 600, cursor: newOrderId.trim() ? "pointer" : "not-allowed",
              }}
            >
              Add
            </button>
          </div>
        </div>

        {/* ── Product breakdown ── */}
        <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
          <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1" }}>
            <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>Product Type Breakdown</div>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Product Type", "Units", "Revenue", "Var. Cost", "Contribution", "Margin"].map((h) => (
                    <th key={h} style={{ textAlign: "left", padding: "10px 14px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#8a94aa", borderBottom: "1px solid #e6e9f1" }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from(
                  // Group active orders by their first line item's product title
                  activeOrders.reduce((m, o) => {
                    const name = o.lineItems?.[0]?.title ?? "Other";
                    if (!m.has(name)) m.set(name, []);
                    m.get(name)!.push(o);
                    return m;
                  }, new Map<string, ShopifyOrder[]>())
                ).map(([name, typeOrders]) => {
                  const units = typeOrders.reduce((s, o) => s + o.lineItemCount, 0);
                  const revenue = typeOrders.reduce((s, o) => s + o.totalPrice, 0);
                  const varCost = typeOrders.reduce((s, o) => {
                    const c = calcOrderCosts(o);
                    const actualShipping = walletShippingByOrderName[o.name] ?? c.shipping;
                    return s + c.productCost + c.transport + c.packaging + actualShipping + o.totalPrice * TXN_FEE_RATE;
                  }, 0);
                  const contribution = revenue - varCost;
                  const margin = revenue > 0 ? (contribution / revenue) * 100 : 0;
                  return (
                    <tr key={name} style={{ borderBottom: "1px solid #e6e9f1" }}>
                      <td style={{ padding: "12px 14px", fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{name}</td>
                      <td style={{ padding: "12px 14px", fontSize: "13px", color: "#4a5670" }}>{units}</td>
                      <td style={{ padding: "12px 14px", fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{inr(revenue)}</td>
                      <td style={{ padding: "12px 14px", fontSize: "13px", color: "#dc2f4a" }}>-{inr(varCost)}</td>
                      <td style={{ padding: "12px 14px", fontSize: "13px", fontWeight: 600, color: contribution >= 0 ? "#0f9960" : "#dc2f4a" }}>
                        {inr(contribution)}
                      </td>
                      <td style={{ padding: "12px 14px", fontSize: "13px", color: margin >= 30 ? "#0f9960" : margin >= 20 ? "#b45309" : "#dc2f4a" }}>
                        {pct(margin)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
