"use client";
import { useState, useEffect, useCallback, useMemo } from "react";
import { useParams } from "next/navigation";
import {
  Bar, Line, ComposedChart, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer,
} from "recharts";
import { inr, inrK, todayIST, toISTDate, toISTTime, fmtDate } from "@/lib/format";
import { GST_RATE } from "@/lib/constants";
import { makeOrderCostCalc, getFixedCosts, getTargets, type CostBreakdown, type ProductCostEntry } from "@/lib/costs";
import { isStoreId } from "@/lib/stores";
import DateRangePicker from "@/app/components/DateRangePicker";
import StatTile from "@/app/components/StatTile";
import { useStoreLive } from "@/app/components/StoreProvider";
import SetupChecklist from "./SetupChecklist";
import type { ShopifyOrder } from "@/lib/shopify";
import type { DailyRow } from "@/lib/data";

const sumCosts = (c: CostBreakdown) =>
  c.productCost + c.transport + c.packaging + c.shipping + c.transactionFee;

// Chart tooltip (redesign 2026-09-25): text stays in ink colours; the series
// colour only appears as the swatch beside each row.
function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { color: string; name: string; value: number }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", padding: "10px 14px", fontSize: "12px", boxShadow: "0 8px 24px rgba(16,26,51,0.12)", minWidth: "150px" }}>
      <p style={{ color: "#101a33", marginBottom: "6px", fontWeight: 700 }}>{label}</p>
      {payload.map((p, i) => (
        <p key={i} style={{ display: "flex", alignItems: "center", gap: "8px", color: "#4a5670", margin: "3px 0" }}>
          <span style={{ width: "8px", height: "8px", borderRadius: "2px", background: p.color, flexShrink: 0 }} />
          <span style={{ flex: 1 }}>{p.name}</span>
          <strong style={{ color: "#101a33" }}>{p.name === "Orders" ? p.value : inr(p.value)}</strong>
        </p>
      ))}
    </div>
  );
}

function KPICard(props: { label: string; value: string; sub?: string; accent: string; trend?: string }) {
  return <StatTile {...props} />;
}

function Section({ title, sub, children }: { title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "16px", overflow: "hidden", boxShadow: "0 1px 2px rgba(16,26,51,0.04), 0 1px 3px rgba(16,26,51,0.06)" }}>
      <div style={{ padding: "16px 20px", borderBottom: "1px solid #eef0f5" }}>
        <div style={{ fontSize: "14px", fontWeight: 700, color: "#101a33", fontFamily: "var(--font-display), var(--font-sans), sans-serif" }}>{title}</div>
        {sub && <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>{sub}</div>}
      </div>
      {children}
    </div>
  );
}

function PayBadge({ status }: { status: string }) {
  const m: Record<string, [string, string]> = {
    PAID: ["#0f9960", "Prepaid"],
    PARTIALLY_PAID: ["#b45309", "Partial Paid"],
    PENDING: ["#b45309", "COD"],
    VOIDED: ["#dc2f4a", "Cancelled"],
    REFUNDED: ["#dc2f4a", "Refunded"],
  };
  const [color, label] = m[status] ?? ["#8a94aa", status];
  return (
    <span style={{ background: `${color}18`, color, border: `1px solid ${color}33`, borderRadius: "20px", padding: "2px 8px", fontSize: "11px", fontWeight: 600, whiteSpace: "nowrap" }}>
      {label}
    </span>
  );
}

function FulfillBadge({ status }: { status: string }) {
  const m: Record<string, [string, string]> = {
    FULFILLED: ["#0f9960", "Shipped"],
    UNFULFILLED: ["#dc2f4a", "Pending"],
    IN_PROGRESS: ["#2563eb", "In Progress"],
    PARTIALLY_FULFILLED: ["#b45309", "Partial"],
  };
  const [color, label] = m[status] ?? ["#8a94aa", status];
  return (
    <span style={{ background: `${color}18`, color, border: `1px solid ${color}33`, borderRadius: "20px", padding: "2px 8px", fontSize: "11px", fontWeight: 600, whiteSpace: "nowrap" }}>
      {label}
    </span>
  );
}

const SHIP_STATUS: Record<string, [string, string]> = {
  delivered:        ["#0f9960", "Delivered"],
  in_transit:       ["#2563eb", "In Transit"],
  out_for_delivery: ["#4a54e1", "Out for Del."],
  pickup_scheduled: ["#7c3aed", "Pickup Sched."],
  picked_up:        ["#b45309", "Picked Up"],
  rto:              ["#dc2f4a", "RTO"],
  cancelled:        ["#dc2f4a", "Cancelled"],
  pending:          ["#8a94aa", "Pending"],
};

function ShipBadge({ status }: { status: string | null }) {
  if (!status) return <span style={{ color: "#8a94aa", fontSize: "11px" }}>—</span>;
  const [color, label] = SHIP_STATUS[status] ?? ["#4a5670", status];
  return (
    <span style={{ background: `${color}18`, color, border: `1px solid ${color}33`, borderRadius: "20px", padding: "2px 8px", fontSize: "11px", fontWeight: 600, whiteSpace: "nowrap" }}>
      {label}
    </span>
  );
}

// Status colours re-stepped for the navy hero card (light-surface hex -> a
// lighter step that keeps contrast on #0b2a4f).
const ON_NAVY: Record<string, string> = {
  "#0f9960": "#5fe0a8",
  "#b45309": "#f6b35c",
  "#dc2f4a": "#ff8a9b",
  "#8a94aa": "rgba(255,255,255,0.6)",
};

function cppColor(cpp: number): string {
  if (cpp <= 0) return "#8a94aa";
  if (cpp < 500) return "#0f9960";
  if (cpp <= 600) return "#b45309";
  return "#dc2f4a";
}

export default function DailyCommandCenter() {
  const params = useParams<{ store: string }>();
  const store = isStoreId(params.store) ? params.store : "towish";
  const storeLive = useStoreLive();
  const [orders, setOrders] = useState<ShopifyOrder[]>([]);
  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [productCosts, setProductCosts] = useState<ProductCostEntry[]>([]);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState("");

  const today = todayIST();
  const yesterday = new Date(Date.now() + 5.5 * 60 * 60 * 1000 - 86400000).toISOString().slice(0, 10);

  const [startDate, setStartDate] = useState(today);
  const [endDate, setEndDate] = useState(today);
  const handleRangeChange = useCallback((s: string, e: string) => {
    setStartDate(s);
    setEndDate(e);
  }, []);

  const fetchData = useCallback(async (since?: string, until?: string) => {
    setLoading(true);
    try {
      // 40-day window covers month-to-date + the 7-day chart with buffer,
      // without hauling the whole year's orders on every page load.
      const defaultSince = new Date(Date.now() + 5.5 * 60 * 60 * 1000 - 40 * 86400000).toISOString().slice(0, 10);
      const sinceDate = since ?? defaultSince;
      const untilDate = until ?? todayIST();
      const [ordersRes, metaRes, costsRes, settingsRes] = await Promise.all([
        fetch(`/api/shopify/orders?since=${sinceDate}&until=${untilDate}`),
        fetch(`/api/meta/insights?since=${sinceDate}&until=${untilDate}`),
        fetch("/api/product-costs"),
        fetch("/api/settings/public"),
      ]);
      const ordersData = await ordersRes.json();
      const metaData = await metaRes.json();
      const costsData = await costsRes.json();
      const settingsData = await settingsRes.json();
      setOrders(ordersData.orders ?? []);
      setDaily(metaData.daily ?? []);
      setProductCosts(costsData.products ?? []);
      setSettings(settingsData ?? {});
      setLastUpdated(new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }));
    } catch {
      // keep existing state
    }
    setLoading(false);
  }, []);

  const fetchRange = useCallback(() => {
    fetchData(startDate, endDate);
  }, [fetchData, startDate, endDate]);

  const syncData = useCallback(async () => {
    setSyncing(true);
    setSyncMsg("");
    try {
      const res = await fetch("/api/refresh", { method: "POST" });
      const data = await res.json();
      const shopify = data.results?.shopify;
      const meta = data.results?.meta;
      const parts = [];
      if (shopify?.synced) parts.push(`${shopify.synced} Shopify orders`);
      if (meta?.synced) parts.push(`Meta today`);
      if (parts.length === 0) {
        setSyncMsg(shopify?.error ? `Shopify: ${shopify.error}` : "Sync failed — check server logs");
      } else {
        const metaNote = meta?.error ? ` · Meta: ${meta.error}` : "";
        setSyncMsg(`✓ ${parts.join(" · ")}${metaNote}`);
      }
      await fetchData();
    } catch (e) {
      setSyncMsg(`Sync failed: ${e instanceof Error ? e.message : "unknown error"}`);
    }
    setSyncing(false);
  }, [fetchData]);

  useEffect(() => { fetchData(); }, [fetchData]);

  const rangeOrders = useMemo(
    () => orders.filter((o) => { const d = toISTDate(o.createdAt); return d >= startDate && d <= endDate && o.financialStatus !== "VOIDED"; }),
    [orders, startDate, endDate]
  );

  const rangeDaily = useMemo(
    () => daily.filter((d) => d.date >= startDate && d.date <= endDate),
    [daily, startDate, endDate]
  );

  // Per-store cost engine (product costs configured in Settings)
  const calcOrderCosts = useMemo(() => makeOrderCostCalc(store, productCosts), [store, productCosts]);
  const fixed = useMemo(() => getFixedCosts(store, settings), [store, settings]);
  const targets = useMemo(() => getTargets(settings), [settings]);

  const rangeRevenueIncGST = useMemo(() => rangeOrders.reduce((s, o) => s + o.totalPrice, 0), [rangeOrders]);
  const rangeRevenue = rangeRevenueIncGST / (1 + GST_RATE); // ex-GST
  const rangeQuantity = useMemo(() => rangeOrders.reduce((s, o) => s + o.lineItemCount, 0), [rangeOrders]);
  const rangeMetaSpend = useMemo(() => rangeDaily.reduce((s, d) => s + d.metaSpend, 0), [rangeDaily]);
  const rangeRealCPP = rangeQuantity > 0 ? rangeMetaSpend / rangeQuantity : 0;
  const rangeGrossProfit = useMemo(() => {
    const active = rangeOrders.filter((o) => o.financialStatus !== "VOIDED");
    const revenue = active.reduce((s, o) => s + o.totalPrice, 0);
    const variableCosts = active.reduce((s, o) => s + sumCosts(calcOrderCosts(o)), 0);
    return revenue - variableCosts - rangeMetaSpend;
  }, [rangeOrders, rangeMetaSpend, calcOrderCosts]);

  const isToday = startDate === today && endDate === today;
  const yesterdayOrders = useMemo(
    () => orders.filter((o) => toISTDate(o.createdAt) === yesterday && o.financialStatus !== "VOIDED"),
    [orders, yesterday]
  );
  const yesterdayRevenue = yesterdayOrders.reduce((s, o) => s + o.totalPrice, 0) / (1 + GST_RATE);
  const yesterdayQuantity = yesterdayOrders.reduce((s, o) => s + o.lineItemCount, 0);
  const revDiff = isToday ? rangeRevenue - yesterdayRevenue : null;
  const ordDiff = isToday ? rangeOrders.length - yesterdayOrders.length : null;
  const qtyDiff = isToday ? rangeQuantity - yesterdayQuantity : null;

  // Month totals (always current month, not affected by date picker)
  const thisMonth = today.slice(0, 7);
  const monthDaily = daily.filter((d) => d.date.startsWith(thisMonth));
  const monthRevenue = monthDaily.reduce((s, d) => s + d.shopifyRevenue, 0) / (1 + GST_RATE);
  const monthOrders = monthDaily.reduce((s, d) => s + d.shopifyOrders, 0);
  const monthQuantity = monthDaily.reduce((s, d) => s + (d.shopifyQuantity ?? 0), 0);
  const monthSpend = monthDaily.reduce((s, d) => s + d.metaSpend, 0);
  const monthRealCPP = monthQuantity > 0 ? monthSpend / monthQuantity : 0;
  const monthRealROAS = monthSpend > 0 ? monthRevenue / monthSpend : 0;
  const daysInMonth = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
  const fixedProrated = (fixed.total / daysInMonth) * monthDaily.length;
  const monthOrdersList = useMemo(() => {
    const monthPrefix = today.slice(0, 7);
    return orders.filter((o) => toISTDate(o.createdAt).startsWith(monthPrefix) && o.financialStatus !== "VOIDED");
  }, [orders, today]);
  const monthVariableCost = useMemo(
    () => monthOrdersList.reduce((s, o) => s + sumCosts(calcOrderCosts(o)), 0),
    [monthOrdersList, calcOrderCosts]
  );
  const monthNetProfit = monthRevenue - monthSpend - monthVariableCost - fixedProrated;

  // 7-day chart (always last 7 days for at-a-glance context)
  const last7 = daily.slice(-7);
  const chartData7 = last7.map((d) => ({
    label: fmtDate(d.date, { day: "2-digit", month: "short" }),
    revenue: d.shopifyRevenue,
    adSpend: d.metaSpend,
    orders: d.shopifyOrders,
  }));

  const todayRow = daily.find((d) => d.date === today);
  const todayMetaSpend = todayRow?.metaSpend ?? 0;
  const totalDailyBudget = targets.dailyAdBudget;
  const budgetRemaining = Math.max(0, totalDailyBudget - todayMetaSpend);
  const totalMetaSpend30 = daily.reduce((s, d) => s + d.metaSpend, 0);
  const totalQty30 = daily.reduce((s, d) => s + (d.shopifyQuantity ?? 0), 0);
  const realCPP30 = totalQty30 > 0 ? totalMetaSpend30 / totalQty30 : 0;

  const rangeDateLabel = startDate === endDate ? startDate : `${startDate} → ${endDate}`;

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1400px", margin: "0 auto" }}>
      {/* Signup stores before go-live: setup checklist above the normal page. */}
      {!storeLive && <SetupChecklist store={store} />}
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>Daily Command Center</h1>
          <p style={{ fontSize: "13px", color: "#8a94aa", marginTop: "3px" }}>
            {new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" })} · IST
          </p>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <DateRangePicker defaultPreset="today" onChange={handleRangeChange} />
          <button
            onClick={fetchRange}
            disabled={loading}
            style={{ padding: "6px 14px", borderRadius: "7px", border: "none", background: "#4a54e1", color: "white", fontSize: "12px", fontWeight: 600, cursor: loading ? "not-allowed" : "pointer", opacity: loading ? 0.6 : 1 }}
          >
            {loading ? "Loading…" : "Load Range"}
          </button>
          {lastUpdated && <span style={{ fontSize: "11px", color: "#8a94aa" }}>Updated {lastUpdated}</span>}
          <button
            onClick={() => fetchData()}
            disabled={loading}
            style={{ padding: "6px 14px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "transparent", color: "#4a5670", fontSize: "12px", cursor: "pointer" }}
          >
            {loading ? "..." : "Reload"}
          </button>
          <button
            onClick={syncData}
            disabled={syncing || loading}
            style={{
              padding: "6px 14px", borderRadius: "7px", border: "none",
              background: syncing ? "#d6dbe6" : "#4a54e1",
              color: "white", fontSize: "12px", fontWeight: 600, cursor: syncing ? "not-allowed" : "pointer",
            }}
          >
            {syncing ? "Syncing…" : "Sync Live Data"}
          </button>
          {syncMsg && (
            <span style={{
              fontSize: "12px", fontWeight: 600, padding: "5px 12px", borderRadius: "7px",
              background: syncMsg.includes("No tokens") || syncMsg.includes("failed") ? "rgba(245,158,11,0.15)" : "rgba(15, 153, 96,0.15)",
              color: syncMsg.includes("No tokens") || syncMsg.includes("failed") ? "#b45309" : "#0f9960",
              border: `1px solid ${syncMsg.includes("No tokens") || syncMsg.includes("failed") ? "rgba(245,158,11,0.3)" : "rgba(15, 153, 96,0.3)"}`,
            }}>{syncMsg}</span>
          )}
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
        {/* ── Top 5 KPI cards ── */}
        <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "12px" }}>
          <KPICard
            label="Orders / Units"
            value={`${rangeOrders.length} / ${rangeQuantity}`}
            sub={isToday ? `Yesterday: ${yesterdayOrders.length} orders / ${yesterdayQuantity} units` : rangeDateLabel}
            accent="#4a54e1"
            trend={isToday && qtyDiff !== null ? (qtyDiff >= 0 ? `+${qtyDiff} units` : `${qtyDiff} units`) : undefined}
          />
          <KPICard
            label="Revenue (ex-GST)"
            value={inrK(rangeRevenue)}
            sub={isToday ? `Yesterday: ${inrK(yesterdayRevenue)}` : rangeDateLabel}
            accent="#0f9960"
            trend={isToday && revDiff !== null ? (revDiff >= 0 ? `+${inrK(revDiff)}` : inrK(revDiff)) : undefined}
          />
          <KPICard
            label="Meta Spend"
            value={inrK(rangeMetaSpend)}
            sub={rangeDateLabel}
            accent="#b45309"
          />
          <KPICard
            label="Real CPP"
            value={rangeRealCPP > 0 ? inrK(rangeRealCPP) : "—"}
            sub="Spend ÷ Units"
            accent={cppColor(rangeRealCPP)}
          />
          <KPICard
            label="Gross Profit"
            value={`${rangeGrossProfit >= 0 ? "+" : ""}${inrK(rangeGrossProfit)}`}
            sub="Rev − Costs − Ads"
            accent={rangeGrossProfit >= 0 ? "#0f9960" : "#dc2f4a"}
          />
        </div>

        {/* ── Orders table for selected range ── */}
        <Section
          title={isToday ? "Today's Orders" : `Orders — ${rangeDateLabel}`}
          sub={`${rangeOrders.length} orders · ${rangeQuantity} units · ${inrK(rangeRevenue)} revenue`}
        >
          {rangeOrders.length === 0 ? (
            <div style={{ padding: "32px", textAlign: "center", color: "#8a94aa", fontSize: "13px" }}>
              No orders for selected period
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr>
                    {(isToday ? ["Time (IST)", "Order #", "Customer", "Items", "Amount", "Payment", "Shopify Status", "Shipping"] : ["Date", "Order #", "Customer", "Items", "Amount", "Payment", "Shopify Status", "Shipping"]).map((h) => (
                      <th key={h} style={{ textAlign: "left", padding: "10px 14px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#8a94aa", borderBottom: "1px solid #e6e9f1" }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rangeOrders.map((o) => (
                    <tr key={o.id} style={{ borderBottom: "1px solid #e6e9f1" }}>
                      <td style={{ padding: "11px 14px", fontSize: "13px", color: "#4a5670", whiteSpace: "nowrap" }}>
                        {isToday ? toISTTime(o.createdAt) : fmtDate(o.createdAt, { day: "2-digit", month: "short" })}
                      </td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", fontWeight: 600, color: "#4a54e1" }}>{o.name}</td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", color: "#101a33" }}>{o.customerName}</td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", color: "#4a5670" }}>{o.lineItemCount}</td>
                      <td style={{ padding: "11px 14px", fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{inr(o.totalPrice)}</td>
                      <td style={{ padding: "11px 14px" }}><PayBadge status={o.financialStatus} /></td>
                      <td style={{ padding: "11px 14px" }}><FulfillBadge status={o.fulfillmentStatus} /></td>
                      <td style={{ padding: "11px 14px" }}><ShipBadge status={o.shipmentStatus ?? null} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Section>

        {/* ── This Month at a Glance (always current month) ──
            Navy hero card (redesign 2026-09-25). Status colours are lifted to
            lighter steps so they stay readable on navy (ON_NAVY, top of file). */}
        <div style={{ position: "relative", overflow: "hidden", background: "linear-gradient(135deg, #0d3260 0%, #0b2a4f 55%, #081f3d 100%)", borderRadius: "18px", padding: "22px 24px", boxShadow: "0 10px 30px rgba(11,42,79,0.25)" }}>
          <div aria-hidden style={{ position: "absolute", top: "-120px", right: "-60px", width: "340px", height: "340px", borderRadius: "50%", background: "radial-gradient(circle, rgba(201,162,74,0.28) 0%, transparent 65%)", pointerEvents: "none" }} />
          <div aria-hidden style={{ position: "absolute", bottom: "-140px", left: "20%", width: "360px", height: "360px", borderRadius: "50%", background: "radial-gradient(circle, rgba(90,99,240,0.25) 0%, transparent 65%)", pointerEvents: "none" }} />
          <div style={{ position: "relative", display: "flex", alignItems: "center", gap: "10px", marginBottom: "18px" }}>
            <span style={{ fontSize: "11px", fontWeight: 700, color: "#e3c77e", textTransform: "uppercase", letterSpacing: "0.12em" }}>This month at a glance</span>
            <span style={{ fontSize: "11px", color: "rgba(255,255,255,0.55)", padding: "2px 8px", borderRadius: "999px", border: "1px solid rgba(255,255,255,0.18)" }}>
              {new Date().toLocaleDateString("en-IN", { month: "long", year: "numeric" })}
            </span>
          </div>
          <div className="grid-stack-mobile" style={{ position: "relative", display: "grid", gridTemplateColumns: "repeat(7, 1fr)", gap: "0" }}>
            {[
              { k: "Revenue", v: inrK(monthRevenue) },
              { k: "Orders", v: String(monthOrders) },
              { k: "Units Sold", v: String(monthQuantity) },
              { k: "Ad Spend", v: inrK(monthSpend) },
              { k: "Real CPP", v: inrK(monthRealCPP), color: cppColor(monthRealCPP) },
              { k: "Real ROAS", v: `${monthRealROAS.toFixed(2)}x`, color: monthRealROAS >= 3 ? "#0f9960" : "#b45309" },
              { k: "Net Profit Est.", v: `${monthNetProfit >= 0 ? "+" : ""}${inrK(monthNetProfit)}`, color: monthNetProfit >= 0 ? "#0f9960" : "#dc2f4a" },
            ].map(({ k, v, color }, i) => (
              <div key={k} style={{ padding: "2px 16px", borderLeft: i === 0 ? "none" : "1px solid rgba(255,255,255,0.1)" }}>
                <div style={{ fontSize: "11px", color: "rgba(255,255,255,0.55)", marginBottom: "6px", textTransform: "uppercase", letterSpacing: "0.06em", whiteSpace: "nowrap" }}>{k}</div>
                <div style={{ fontSize: "22px", fontWeight: 800, color: color ? (ON_NAVY[color] ?? "#ffffff") : "#ffffff", fontFamily: "var(--font-display), var(--font-sans), sans-serif", letterSpacing: "-0.02em" }}>{v}</div>
              </div>
            ))}
          </div>
        </div>

        {/* ── Two-column: Meta Today + 7-day chart ── */}
        <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "280px 1fr", gap: "16px" }}>
          <Section title="Meta Today" sub="Active campaigns">
            <div style={{ padding: "4px 0" }}>
              {[
                { k: "Spend Today", v: inr(todayMetaSpend), color: "#b45309" },
                { k: "Daily Budget", v: inrK(totalDailyBudget) },
                { k: "Budget Remaining", v: inrK(budgetRemaining), color: budgetRemaining > 500 ? "#0f9960" : "#dc2f4a" },
                { k: "30d Real CPP", v: inrK(realCPP30), color: cppColor(realCPP30) },
                { k: "Target ROAS", v: `${targets.targetROAS.toFixed(1)}x` },
              ].map(({ k, v, color }) => (
                <div key={k} style={{ display: "flex", justifyContent: "space-between", padding: "9px 16px", borderBottom: "1px solid #e6e9f1" }}>
                  <span style={{ fontSize: "12px", color: "#4a5670" }}>{k}</span>
                  <span style={{ fontSize: "12px", fontWeight: 600, color: color ?? "#101a33" }}>{v}</span>
                </div>
              ))}
            </div>
          </Section>

          <Section title="Last 7 Days — Revenue vs Ad Spend" sub="Bars = revenue · line = ad spend (both ₹, one scale)">
            <div style={{ padding: "16px 16px 8px" }}>
              <ResponsiveContainer width="100%" height={230}>
                <ComposedChart data={chartData7} margin={{ top: 8, right: 8, bottom: 0, left: 4 }} barCategoryGap="28%">
                  <CartesianGrid stroke="#eef0f5" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: "#8a94aa" }} tickLine={false} axisLine={false} dy={6} />
                  <YAxis tick={{ fontSize: 11, fill: "#8a94aa" }} tickLine={false} axisLine={false} tickFormatter={(v) => inrK(v)} width={52} />
                  <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(74,84,225,0.06)" }} />
                  <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: "12px", paddingTop: "8px", color: "#4a5670" }} />
                  <Bar dataKey="revenue" name="Revenue" fill="#2a78d6" radius={[4, 4, 0, 0]} maxBarSize={36} />
                  <Line type="monotone" dataKey="adSpend" name="Ad Spend" stroke="#eb6834" strokeWidth={2} dot={{ r: 3, strokeWidth: 2, fill: "#ffffff" }} activeDot={{ r: 5 }} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </Section>
        </div>

        {/* ── Recent orders (last 10 overall) ── */}
        <Section title="Recent Orders" sub="Last 10 orders across all days">
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Order #", "Customer", "Date", "Items", "Amount", "Payment", "Shopify Status", "Shipping"].map((h) => (
                    <th key={h} style={{ textAlign: "left", padding: "10px 14px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#8a94aa", borderBottom: "1px solid #e6e9f1" }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {orders.slice(0, 10).map((o) => (
                  <tr key={o.id} style={{ borderBottom: "1px solid #e6e9f1" }}>
                    <td style={{ padding: "11px 14px", fontSize: "13px", fontWeight: 600, color: "#4a54e1" }}>{o.name}</td>
                    <td style={{ padding: "11px 14px", fontSize: "13px", color: "#101a33" }}>{o.customerName}</td>
                    <td style={{ padding: "11px 14px", fontSize: "13px", color: "#4a5670", whiteSpace: "nowrap" }}>
                      {fmtDate(o.createdAt, { day: "2-digit", month: "short" })}
                    </td>
                    <td style={{ padding: "11px 14px", fontSize: "13px", color: "#4a5670" }}>{o.lineItemCount}</td>
                    <td style={{ padding: "11px 14px", fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{inr(o.totalPrice)}</td>
                    <td style={{ padding: "11px 14px" }}><PayBadge status={o.financialStatus} /></td>
                    <td style={{ padding: "11px 14px" }}><FulfillBadge status={o.fulfillmentStatus} /></td>
                    <td style={{ padding: "11px 14px" }}><ShipBadge status={o.shipmentStatus ?? null} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      </div>
    </div>
  );
}
