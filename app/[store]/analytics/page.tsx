"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, LabelList } from "recharts";
import DateRangePicker from "@/app/components/DateRangePicker";
import StatTile from "@/app/components/StatTile";
import { useParams } from "next/navigation";
import TrendChart from "./TrendChart";
import PaymentMix from "./PaymentMix";
import RtoRanking from "./RtoRanking";
import { useAnalyticsSource } from "./shared";
import { isStoreId } from "@/lib/stores";
import { inr, inrK } from "@/lib/format";

// Analytics → which products sell fastest (2026-09-25). Built for one
// decision: which products to push. Data: /api/analytics/products.
// Colours follow the dashboard's dataviz rules: one series colour (blue) for
// sales speed, status colours only for delivery outcome, medals for rank.

interface Product {
  key: string; title: string; imageUrl: string | null; status: string | null;
  launchedAt: string; launchSource: "shopify" | "first_sale"; daysTo10: number | null;
  units: number; orders: number; revenue: number; activeDays: number; unitsPerDay: number;
  last7: number; prev7: number; delivered: number; returned: number; deliveryRate: number | null; daily: number[];
}
interface Resp { range: { since: string; until: string; days: number }; totals: { products: number; units: number; revenue: number }; products: Product[] }

const C = {
  ink: "#101a33", dim: "#4a5670", faint: "#8a94aa", border: "#e6e9f1", soft: "#eef0f5",
  series: "#2a78d6", good: "#0f9960", warn: "#b45309", bad: "#dc2f4a",
};
const MEDALS = [
  { label: "1st", color: "#c9a24a", bg: "linear-gradient(135deg, #fff8e6, #fbe9bd)" },
  { label: "2nd", color: "#8a94aa", bg: "linear-gradient(135deg, #f5f7fb, #e4e8f0)" },
  { label: "3rd", color: "#b8743a", bg: "linear-gradient(135deg, #fdf1e7, #f6dcc4)" },
];
const card: React.CSSProperties = { background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "16px", boxShadow: "0 1px 2px rgba(16,26,51,0.04), 0 1px 3px rgba(16,26,51,0.06)" };

function perDay(n: number): string {
  return n >= 10 ? n.toFixed(0) : n >= 1 ? n.toFixed(1) : n.toFixed(2);
}
function fmtDay(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "2-digit" });
}

function Thumb({ p, size = 40 }: { p: Product; size?: number }) {
  return p.imageUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={p.imageUrl} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: "10px", objectFit: "cover", border: `1px solid ${C.border}`, flexShrink: 0, background: "#f7f8fc" }} />
  ) : (
    <div style={{ width: size, height: size, borderRadius: "10px", background: "#eef0ff", color: "#4a54e1", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: size / 2.6, flexShrink: 0 }}>
      {p.title.slice(0, 1)}
    </div>
  );
}

function Momentum({ p }: { p: Product }) {
  if (p.prev7 === 0 && p.last7 === 0) return <span style={{ fontSize: "11px", color: C.faint }}>—</span>;
  if (p.prev7 === 0) return <Pill color={C.good} text="▲ new this week" />;
  // Percentages on tiny numbers mislead ("▲ 600%" for 7 vs 1) — show counts.
  if (p.prev7 < 3) {
    const color = p.last7 > p.prev7 ? C.good : p.last7 < p.prev7 ? C.bad : C.dim;
    return <Pill color={color} text={`${p.last7 > p.prev7 ? "▲" : p.last7 < p.prev7 ? "▼" : "●"} ${p.last7} vs ${p.prev7}`} />;
  }
  const pct = Math.round(((p.last7 - p.prev7) / p.prev7) * 100);
  if (Math.abs(pct) < 10) return <Pill color={C.dim} text="● steady" />;
  return pct > 0 ? <Pill color={C.good} text={`▲ ${pct}%`} /> : <Pill color={C.bad} text={`▼ ${Math.abs(pct)}%`} />;
}

function Pill({ color, text }: { color: string; text: string }) {
  return <span style={{ display: "inline-block", fontSize: "11px", fontWeight: 700, padding: "3px 8px", borderRadius: "999px", color, background: `${color}14`, whiteSpace: "nowrap" }}>{text}</span>;
}

function Delivery({ p }: { p: Product }) {
  if (p.deliveryRate === null) return <span style={{ fontSize: "11px", color: C.faint }} title="Fewer than 3 shipments delivered or returned yet">too early</span>;
  const r = p.deliveryRate;
  const [color, word] = r >= 85 ? [C.good, "✓"] : r >= 70 ? [C.warn, "!"] : [C.bad, "✕"];
  return (
    <span title={`${p.delivered} delivered · ${p.returned} returned`} style={{ display: "inline-flex", alignItems: "center", gap: "6px", fontSize: "12px", fontWeight: 700, color: C.ink }}>
      <span style={{ width: "18px", height: "18px", borderRadius: "50%", background: `${color}1a`, color, display: "inline-flex", alignItems: "center", justifyContent: "center", fontSize: "11px" }}>{word}</span>
      {r}%
    </span>
  );
}

function Sparkline({ data, w = 110, h = 28 }: { data: number[]; w?: number; h?: number }) {
  if (data.length < 2) return null;
  const max = Math.max(1, ...data);
  const step = w / (data.length - 1);
  const pts = data.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(" ");
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden style={{ display: "block" }}>
      <polygon points={`0,${h} ${pts} ${w},${h}`} fill="rgba(42,120,214,0.10)" />
      <polyline points={pts} fill="none" stroke={C.series} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

function Podium({ products }: { products: Product[] }) {
  const top = products.slice(0, 3);
  if (!top.length) return null;
  return (
    <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: `repeat(${top.length}, 1fr)`, gap: "16px" }}>
      {top.map((p, i) => (
        <div key={p.key} style={{ ...card, padding: "18px", position: "relative", overflow: "hidden", background: MEDALS[i].bg, border: `1px solid ${MEDALS[i].color}40` }}>
          <div style={{ position: "absolute", top: "14px", right: "14px", fontSize: "11px", fontWeight: 800, color: MEDALS[i].color, letterSpacing: "0.06em", textTransform: "uppercase" }}>{MEDALS[i].label} fastest</div>
          <div style={{ display: "flex", gap: "14px", alignItems: "center", marginBottom: "16px", paddingRight: "80px" }}>
            <Thumb p={p} size={64} />
            <div style={{ fontSize: "14px", fontWeight: 700, color: C.ink, lineHeight: 1.3 }}>{p.title}</div>
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: "6px" }}>
            <span style={{ fontSize: "34px", fontWeight: 800, color: C.ink, letterSpacing: "-0.03em", fontFamily: "var(--font-display), var(--font-sans), sans-serif" }}>{perDay(p.unitsPerDay)}</span>
            <span style={{ fontSize: "13px", color: C.dim }}>sold per day</span>
          </div>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "12px", alignItems: "center" }}>
            <Pill color={C.ink} text={`${p.units} sold`} />
            {p.daysTo10 !== null && <Pill color="#4a54e1" text={`10 sales in ${p.daysTo10 === 0 ? "<1" : p.daysTo10} day${p.daysTo10 === 1 ? "" : "s"}`} />}
            <Momentum p={p} />
          </div>
        </div>
      ))}
    </div>
  );
}

function Insights({ products }: { products: Product[] }) {
  const lines: { icon: string; color: string; head: string; text: string }[] = [];
  const push = products.find((p) => p.units >= 5 && (p.deliveryRate === null || p.deliveryRate >= 80));
  if (push) lines.push({ icon: "🚀", color: C.good, head: "Push this", text: `${push.title} — ${perDay(push.unitsPerDay)} a day${push.deliveryRate !== null ? `, ${push.deliveryRate}% delivered` : ""}.` });
  const quick = [...products].filter((p) => p.daysTo10 !== null).sort((a, b) => (a.daysTo10 ?? 1e9) - (b.daysTo10 ?? 1e9))[0];
  if (quick) lines.push({ icon: "⚡", color: "#4a54e1", head: "Fastest start", text: `${quick.title} reached 10 sales ${quick.daysTo10 === 0 ? "on launch day" : `in ${quick.daysTo10} day${quick.daysTo10 === 1 ? "" : "s"}`} after launch.` });
  const slowing = [...products].filter((p) => p.prev7 >= 5).map((p) => ({ p, d: (p.last7 - p.prev7) / p.prev7 })).sort((a, b) => a.d - b.d)[0];
  if (slowing && slowing.d <= -0.25) lines.push({ icon: "📉", color: C.warn, head: "Losing steam", text: `${slowing.p.title} — ${slowing.p.last7} this week vs ${slowing.p.prev7} last week.` });
  const risky = [...products].filter((p) => p.deliveryRate !== null && p.delivered + p.returned >= 5).sort((a, b) => (a.deliveryRate ?? 100) - (b.deliveryRate ?? 100))[0];
  if (risky && (risky.deliveryRate ?? 100) < 75) lines.push({ icon: "↩", color: C.bad, head: "Watch returns", text: `${risky.title} — only ${risky.deliveryRate}% of shipments delivered (${risky.returned} came back).` });
  if (!lines.length) return null;
  return (
    <div style={{ ...card, padding: "18px 20px", background: "linear-gradient(135deg, #0d3260 0%, #0b2a4f 60%, #081f3d 100%)", border: "none", boxShadow: "0 10px 30px rgba(11,42,79,0.22)" }}>
      <div style={{ fontSize: "11px", fontWeight: 700, color: "#e3c77e", letterSpacing: "0.12em", textTransform: "uppercase", marginBottom: "12px" }}>What to do</div>
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: `repeat(${Math.min(lines.length, 2)}, 1fr)`, gap: "12px 24px" }}>
        {lines.map((l) => (
          <div key={l.head} style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}>
            <span style={{ width: "32px", height: "32px", borderRadius: "10px", background: "rgba(255,255,255,0.1)", display: "flex", alignItems: "center", justifyContent: "center", flexShrink: 0, fontSize: "15px" }}>{l.icon}</span>
            <div>
              <div style={{ fontSize: "13px", fontWeight: 700, color: "#ffffff" }}>{l.head}</div>
              <div style={{ fontSize: "13px", color: "rgba(255,255,255,0.72)", marginTop: "2px", lineHeight: 1.45 }}>{l.text}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function VelocityChart({ products }: { products: Product[] }) {
  const data = products.slice(0, 10).map((p) => ({ name: p.title.length > 34 ? `${p.title.slice(0, 33)}…` : p.title, full: p.title, perDay: p.unitsPerDay, units: p.units }));
  if (!data.length) return null;
  return (
    <div style={{ ...card, overflow: "hidden" }}>
      <div style={{ padding: "16px 20px", borderBottom: `1px solid ${C.soft}` }}>
        <div style={{ fontSize: "14px", fontWeight: 700, color: C.ink, fontFamily: "var(--font-display), var(--font-sans), sans-serif" }}>Sales speed — top 10</div>
        <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>Units sold per day while on sale in this period</div>
      </div>
      <div style={{ padding: "12px 20px 8px" }}>
        <ResponsiveContainer width="100%" height={Math.max(220, data.length * 38)}>
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 48, bottom: 4, left: 0 }} barCategoryGap="28%">
            <CartesianGrid stroke={C.soft} horizontal={false} />
            <XAxis type="number" tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={false} />
            <YAxis type="category" dataKey="name" width={230} tick={{ fontSize: 12, fill: C.dim }} tickLine={false} axisLine={false} />
            <Tooltip
              cursor={{ fill: "rgba(74,84,225,0.05)" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const d = payload[0].payload as (typeof data)[number];
                return (
                  <div style={{ background: "#fff", border: `1px solid ${C.border}`, borderRadius: "12px", padding: "10px 14px", fontSize: "12px", boxShadow: "0 8px 24px rgba(16,26,51,0.12)" }}>
                    <div style={{ fontWeight: 700, color: C.ink, marginBottom: "4px" }}>{d.full}</div>
                    <div style={{ color: C.dim }}><strong style={{ color: C.ink }}>{perDay(d.perDay)}</strong> per day · {d.units} sold</div>
                  </div>
                );
              }}
            />
            <Bar dataKey="perDay" fill={C.series} radius={[0, 4, 4, 0]} maxBarSize={22}>
              <LabelList dataKey="perDay" position="right" formatter={(v: unknown) => perDay(Number(v))} style={{ fontSize: 11, fill: C.dim, fontWeight: 600 }} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

type SortKey = "unitsPerDay" | "units" | "daysTo10" | "revenue" | "deliveryRate" | "launchedAt" | "momentum";

function ProductTable({ products }: { products: Product[] }) {
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "unitsPerDay", dir: -1 });
  const maxPerDay = Math.max(0.01, ...products.map((p) => p.unitsPerDay));
  const rows = useMemo(() => {
    const val = (p: Product): number | string => {
      if (sort.key === "momentum") return p.prev7 === 0 ? (p.last7 > 0 ? 1e6 : -1e6) : (p.last7 - p.prev7) / p.prev7;
      if (sort.key === "daysTo10") return p.daysTo10 ?? (sort.dir === 1 ? 1e9 : -1e9);
      if (sort.key === "deliveryRate") return p.deliveryRate ?? (sort.dir === 1 ? 1e9 : -1e9);
      return p[sort.key];
    };
    return [...products].sort((a, b) => {
      const x = val(a), y = val(b);
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  }, [products, sort]);
  const th = (key: SortKey | null, label: string, align: "left" | "right" = "left", hint?: string) => (
    <th
      title={hint}
      onClick={key ? () => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === "daysTo10" || key === "launchedAt" ? 1 : -1 })) : undefined}
      style={{ padding: "10px 12px", textAlign: align, cursor: key ? "pointer" : "default", whiteSpace: "nowrap", userSelect: "none", color: sort.key === key ? C.ink : undefined }}
    >
      {label}{key && sort.key === key ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
    </th>
  );
  return (
    <div style={{ ...card, overflow: "hidden" }}>
      <div style={{ padding: "16px 20px", borderBottom: `1px solid ${C.soft}`, display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: "8px" }}>
        <div>
          <div style={{ fontSize: "14px", fontWeight: 700, color: C.ink, fontFamily: "var(--font-display), var(--font-sans), sans-serif" }}>All products</div>
          <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>Click a column to sort · hover a delivery % for the counts</div>
        </div>
        <span style={{ fontSize: "12px", color: C.faint }}>{products.length} products</span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "980px" }}>
          <thead>
            <tr>
              {th(null, "Product")}
              {th("launchedAt", "Launched")}
              {th("daysTo10", "10 sales in", "right", "Days from launch to the 10th unit sold (all time)")}
              {th("units", "Sold", "right")}
              {th("unitsPerDay", "Per day", "left", "Units sold per day while on sale in this period")}
              {th("momentum", "This week", "left", "Last 7 days vs the 7 days before")}
              {th("deliveryRate", "Delivered", "left", "Delivered vs returned, among this period's orders that finished shipping")}
              {th("revenue", "Revenue", "right")}
              {th(null, "Daily sales")}
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.key}>
                <td style={{ padding: "10px 12px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "12px", maxWidth: "320px" }}>
                    <Thumb p={p} />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink, lineHeight: 1.3 }}>{p.title}</div>
                      {p.status && p.status !== "ACTIVE" && <div style={{ fontSize: "10px", color: C.faint, marginTop: "2px", textTransform: "uppercase", letterSpacing: "0.05em" }}>{p.status.toLowerCase()}</div>}
                    </div>
                  </div>
                </td>
                <td style={{ padding: "10px 12px", fontSize: "12px", color: C.dim, whiteSpace: "nowrap" }} title={p.launchSource === "shopify" ? "Added in Shopify" : "First sale (Shopify date unknown)"}>{fmtDay(p.launchedAt)}</td>
                <td style={{ padding: "10px 12px", textAlign: "right", fontSize: "13px", fontWeight: 600, color: p.daysTo10 === null ? C.faint : C.ink, whiteSpace: "nowrap" }}>
                  {p.daysTo10 === null ? "not yet" : p.daysTo10 === 0 ? "< 1 day" : `${p.daysTo10} day${p.daysTo10 === 1 ? "" : "s"}`}
                </td>
                <td style={{ padding: "10px 12px", textAlign: "right", fontSize: "13px", fontWeight: 600, color: C.ink }}>{p.units}</td>
                <td style={{ padding: "10px 12px", minWidth: "150px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <div style={{ flex: 1, height: "8px", borderRadius: "999px", background: C.soft, overflow: "hidden", minWidth: "70px" }}>
                      <div style={{ width: `${Math.max(3, (p.unitsPerDay / maxPerDay) * 100)}%`, height: "100%", background: C.series, borderRadius: "999px" }} />
                    </div>
                    <span style={{ fontSize: "12px", fontWeight: 700, color: C.ink, minWidth: "34px", textAlign: "right" }}>{perDay(p.unitsPerDay)}</span>
                  </div>
                </td>
                <td style={{ padding: "10px 12px" }}><Momentum p={p} /></td>
                <td style={{ padding: "10px 12px" }}><Delivery p={p} /></td>
                <td style={{ padding: "10px 12px", textAlign: "right", fontSize: "13px", color: C.ink, whiteSpace: "nowrap" }}>{inr(p.revenue)}</td>
                <td style={{ padding: "10px 12px" }}><Sparkline data={p.daily} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function AnalyticsPage() {
  const params = useParams<{ store: string }>();
  const store = isStoreId(params.store) ? params.store : "towish";
  // P&L data for the admin cards (trend, prepaid vs COD, top RTO), loaded once.
  const pnl = useAnalyticsSource(store);
  const [range, setRange] = useState<{ since: string; until: string } | null>(null);
  const [data, setData] = useState<Resp | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const handleRange = useCallback((since: string, until: string) => setRange({ since, until }), []);

  useEffect(() => {
    if (!range) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    fetch(`/api/analytics/products?since=${range.since}&until=${range.until}`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        return d as Resp;
      })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [range]);

  const products = data?.products ?? [];
  const productInfos = useMemo(() => (data?.products ?? []).map((p) => ({ key: p.key, title: p.title, imageUrl: p.imageUrl })), [data]);
  const fastest = products[0];
  const bestDelivery = [...products].filter((p) => p.deliveryRate !== null && p.delivered + p.returned >= 5).sort((a, b) => (b.deliveryRate ?? 0) - (a.deliveryRate ?? 0))[0];

  return (
    <div style={{ padding: "24px 28px", maxWidth: "1400px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: C.ink, margin: 0 }}>Analytics</h1>
          <p style={{ fontSize: "13px", color: C.faint, marginTop: "4px" }}>Sales, profit and RTO over time, and which products sell fastest</p>
        </div>
        <DateRangePicker defaultPreset="30d" onChange={handleRange} />
      </div>

      {!pnl.forbidden && (
        <div style={{ display: "flex", flexDirection: "column", gap: "18px", marginBottom: "18px" }}>
          <TrendChart store={store} range={range} src={pnl.src} error={pnl.error} />
          <PaymentMix store={store} range={range} src={pnl.src} products={productInfos} />
          <RtoRanking store={store} range={range} src={pnl.src} products={productInfos} />
        </div>
      )}

      {error && <div style={{ ...card, padding: "14px 18px", color: C.bad, fontSize: "13px", marginBottom: "16px" }}>Couldn&apos;t load analytics: {error}</div>}

      {loading && !data ? (
        <div style={{ ...card, padding: "60px", textAlign: "center", color: C.faint, fontSize: "13px" }}>Crunching sales…</div>
      ) : products.length === 0 ? (
        <div style={{ ...card, padding: "60px", textAlign: "center", color: C.faint, fontSize: "13px" }}>No sales in this period.</div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "18px", opacity: loading ? 0.6 : 1, transition: "opacity 0.2s" }}>
          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "14px" }}>
            <StatTile label="Products sold" value={data!.totals.products} sub={`${data!.range.days} day${data!.range.days === 1 ? "" : "s"}`} accent="#4a54e1" />
            <StatTile label="Units sold" value={data!.totals.units.toLocaleString("en-IN")} sub={`${inrK(data!.totals.revenue)} revenue`} accent="#2a78d6" />
            <StatTile label="Fastest seller" value={fastest ? `${perDay(fastest.unitsPerDay)}/day` : "—"} sub={fastest?.title} accent="#c9a24a" />
            <StatTile label="Best delivery rate" value={bestDelivery ? `${bestDelivery.deliveryRate}%` : "—"} sub={bestDelivery ? bestDelivery.title : "needs 5+ finished shipments"} accent="#0f9960" />
          </div>
          <Podium products={products} />
          <Insights products={products} />
          <VelocityChart products={products} />
          <ProductTable products={products} />
        </div>
      )}
    </div>
  );
}
