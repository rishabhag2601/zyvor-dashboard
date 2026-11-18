"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ComposedChart, Bar, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, ReferenceLine } from "recharts";
import DateRangePicker from "@/app/components/DateRangePicker";
import StatTile from "@/app/components/StatTile";
import type { Diagnosis, DiagnosisDay, DiagnosisProduct, DiagnosisOrder, PaymentKind } from "@/lib/diagnosis";
import { useCourierProvider } from "@/app/components/ui";

// Diagnosis (2026-10-22): everything about one product, to decide whether to
// keep pushing it. Data: /api/diagnosis (lib/diagnosis.ts has the rules).
// Chart colours follow the dashboard's dataviz rules: revenue series 1 blue,
// ad spend series 2 orange, status colours only for order outcomes.

const C = {
  ink: "#101a33", dim: "#4a5670", faint: "#8a94aa", border: "#e6e9f1", soft: "#f5f6fa", accent: "#4a54e1",
  revenue: "#2a78d6", ads: "#eb6834", good: "#0f9960", bad: "#dc2f4a", warn: "#b45309", open: "#8a94aa", gold: "#c9a24a",
};
const card: React.CSSProperties = { background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "16px", boxShadow: "0 1px 2px rgba(16,26,51,0.04), 0 1px 3px rgba(16,26,51,0.06)" };
const th: React.CSSProperties = { textAlign: "right", padding: "9px 10px", fontSize: "11px", fontWeight: 600, color: C.faint, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" };
const td: React.CSSProperties = { textAlign: "right", padding: "9px 10px", fontSize: "13px", color: C.ink, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" };

type Grain = "day" | "week" | "month";

function money(n: number): string {
  const a = Math.abs(n), s = n < 0 ? "-" : "";
  if (a >= 100000) return `${s}₹${(a / 100000).toFixed(2)}L`;
  if (a >= 10000) return `${s}₹${(a / 1000).toFixed(1)}K`;
  return `${s}₹${Math.round(a).toLocaleString("en-IN")}`;
}
function full(n: number): string {
  return `${n < 0 ? "-" : ""}₹${Math.abs(Math.round(n)).toLocaleString("en-IN")}`;
}
function pctText(n: number | null): string {
  return n === null ? "—" : `${n.toFixed(1)}%`;
}
function fmtDay(d: string): string {
  return new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short" });
}
function bucketOf(date: string, grain: Grain): string {
  if (grain === "day") return date;
  if (grain === "month") return date.slice(0, 7);
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7));
  return t.toISOString().slice(0, 10);
}
function bucketLabel(b: string, grain: Grain): string {
  if (grain === "month") return new Date(`${b}-01T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "short", year: "2-digit" });
  return grain === "week" ? `Wk ${fmtDay(b)}` : fmtDay(b);
}

interface Period extends Omit<DiagnosisDay, "date"> { key: string; label: string }

function groupDays(days: DiagnosisDay[], grain: Grain): Period[] {
  const m = new Map<string, Period>();
  for (const d of days) {
    const k = bucketOf(d.date, grain);
    let p = m.get(k);
    if (!p) {
      p = { key: k, label: bucketLabel(k, grain), orders: 0, units: 0, delivered: 0, rto: 0, cancelled: 0, open: 0, cod: 0, partial: 0, prepaid: 0,
        revenue: 0, productCost: 0, shipping: 0, gst: 0, txnFee: 0, rtoPackaging: 0, aiCalls: 0, aiCost: 0, adSpend: 0, profit: 0 };
      m.set(k, p);
    }
    for (const f of ["orders", "units", "delivered", "rto", "cancelled", "open", "cod", "partial", "prepaid", "revenue", "productCost", "shipping", "gst", "txnFee", "rtoPackaging", "aiCalls", "aiCost", "adSpend", "profit"] as const) p[f] += d[f];
  }
  return [...m.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function Thumb({ url, title, size = 44 }: { url: string | null; title: string; size?: number }) {
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt="" width={size} height={size} style={{ width: size, height: size, borderRadius: "10px", objectFit: "cover", border: `1px solid ${C.border}`, flexShrink: 0, background: "#f7f8fc" }} />
  ) : (
    <div style={{ width: size, height: size, borderRadius: "10px", background: "#eef0ff", color: C.accent, display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 800, fontSize: size / 2.6, flexShrink: 0 }}>{title.slice(0, 1)}</div>
  );
}

function Segmented<T extends string>({ value, options, onChange }: { value: T; options: { id: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div style={{ display: "inline-flex", background: C.soft, border: `1px solid ${C.border}`, borderRadius: "10px", padding: "3px", gap: "2px" }}>
      {options.map((o) => (
        <button key={o.id} onClick={() => onChange(o.id)} style={{ border: "none", cursor: "pointer", padding: "5px 12px", borderRadius: "8px", fontSize: "12px", fontWeight: 600, background: value === o.id ? "#ffffff" : "transparent", color: value === o.id ? C.ink : C.dim, boxShadow: value === o.id ? "0 1px 2px rgba(16,26,51,0.08)" : "none" }}>{o.label}</button>
      ))}
    </div>
  );
}

function SectionTitle({ title, sub, right }: { title: string; sub?: string; right?: React.ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap", marginBottom: "14px" }}>
      <div>
        <h2 style={{ fontSize: "16px", fontWeight: 700, color: C.ink, margin: 0 }}>{title}</h2>
        {sub && <p style={{ fontSize: "12px", color: C.faint, margin: "4px 0 0" }}>{sub}</p>}
      </div>
      {right}
    </div>
  );
}

// ── Product picker ──────────────────────────────────────────────────────────

function ProductPicker({ products, value, onChange }: { products: DiagnosisProduct[]; value: string | null; onChange: (k: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  const current = products.find((p) => p.key === value);
  const list = products.filter((p) => !q || p.title.toLowerCase().includes(q.toLowerCase())).slice(0, 80);
  return (
    <div ref={ref} style={{ position: "relative", flex: "1 1 360px", maxWidth: "560px", minWidth: 0 }}>
      <button onClick={() => setOpen(!open)} style={{ ...card, width: "100%", display: "flex", alignItems: "center", gap: "12px", padding: "10px 14px", cursor: "pointer", textAlign: "left" }}>
        {current ? <Thumb url={current.imageUrl} title={current.title} size={36} /> : null}
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: "11px", color: C.faint, fontWeight: 600 }}>Product</div>
          <div style={{ fontSize: "14px", fontWeight: 700, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{current?.title ?? "Select a product"}</div>
        </div>
        <span style={{ color: C.faint, fontSize: "12px" }}>▾</span>
      </button>
      {open && (
        <div style={{ ...card, position: "absolute", top: "calc(100% + 6px)", left: 0, right: 0, zIndex: 30, padding: "8px", maxHeight: "420px", display: "flex", flexDirection: "column" }}>
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search products…" style={{ border: `1px solid ${C.border}`, borderRadius: "10px", padding: "9px 12px", fontSize: "13px", marginBottom: "6px", outline: "none" }} />
          <div style={{ overflowY: "auto" }}>
            {list.map((p) => (
              <button key={p.key} onClick={() => { onChange(p.key); setOpen(false); setQ(""); }} style={{ width: "100%", display: "flex", alignItems: "center", gap: "10px", padding: "8px", border: "none", borderRadius: "10px", cursor: "pointer", textAlign: "left", background: p.key === value ? "#eef0ff" : "transparent" }}>
                <Thumb url={p.imageUrl} title={p.title} size={32} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize: "13px", fontWeight: 600, color: C.ink, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{p.title}</div>
                  <div style={{ fontSize: "11px", color: C.faint }}>{p.orders.toLocaleString("en-IN")} orders · {p.last30Orders} in last 30 days · since {fmtDay(p.firstOrder)}</div>
                </div>
              </button>
            ))}
            {list.length === 0 && <div style={{ padding: "16px", fontSize: "13px", color: C.faint, textAlign: "center" }}>No product matches.</div>}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Verdict ─────────────────────────────────────────────────────────────────

function Verdict({ d }: { d: Diagnosis }) {
  const t = d.totals;
  const lines: { tone: "good" | "bad" | "warn"; text: string }[] = [];
  if (t.orders === 0) return null;
  lines.push(t.profit >= 0
    ? { tone: "good", text: `Made ${full(t.profit)} so far, ${full(t.profitPerOrder ?? 0)} per order, after ads, shipping, product cost, fees and AI calls.` }
    : { tone: "bad", text: `Lost ${full(-t.profit)} so far (${full(t.profitPerOrder ?? 0)} per order) after all costs.` });
  if (t.open > 0) lines.push({ tone: t.expectedOpenProfit >= 0 ? "good" : "warn", text: `${t.open} orders still open (${full(t.openValue)}). At this product's ${pctText(t.deliveryRate)} delivery rate they should add about ${full(t.expectedOpenProfit)}, so expect ${full(t.expectedProfit)} in total.` });
  if (t.breakEvenAdCostPerOrder !== null && t.adCostPerOrder !== null && t.adSpend > 0) {
    const room = t.breakEvenAdCostPerOrder - t.adCostPerOrder;
    lines.push(room > 0
      ? { tone: room > t.breakEvenAdCostPerOrder * 0.3 ? "good" : "warn", text: `Ads cost ${full(t.adCostPerOrder)} per order. The product breaks even up to about ${full(t.breakEvenAdCostPerOrder)} per order, so there is ${full(room)} of room.` }
      : { tone: "bad", text: `Ads cost ${full(t.adCostPerOrder)} per order, above the break-even of about ${full(t.breakEvenAdCostPerOrder)}. Every extra order loses money.` });
  } else if (t.adSpend === 0) {
    lines.push({ tone: "warn", text: "No ad spend is counted for this product. Tick its ad sets in the Ads section below." });
  }
  // Trend: last 4 full weeks vs the 4 before, on ad cost per order.
  const weeks = groupDays(d.daily, "week");
  if (weeks.length >= 9 && t.adSpend > 0) {
    const done = weeks.slice(0, -1);
    const a = done.slice(-4), b = done.slice(-8, -4);
    const cpo = (ps: Period[]) => { const o = ps.reduce((s, p) => s + p.orders, 0); return o ? ps.reduce((s, p) => s + p.adSpend, 0) / o : 0; };
    const ord = (ps: Period[]) => ps.reduce((s, p) => s + p.orders, 0) / 4;
    const ca = cpo(a), cb = cpo(b);
    if (cb > 0) {
      const ch = Math.round(((ca - cb) / cb) * 100);
      lines.push({ tone: ch > 15 ? "bad" : ch < -10 ? "good" : "warn", text: `Last 4 weeks: ${Math.round(ord(a))} orders/week at ${full(ca)} ad cost per order, against ${Math.round(ord(b))}/week at ${full(cb)} the 4 weeks before (${ch >= 0 ? "+" : ""}${ch}%).` });
    }
  }
  if (t.rtoRate !== null) lines.push({ tone: t.rtoRate > 30 ? "bad" : t.rtoRate > 20 ? "warn" : "good", text: `RTO ${pctText(t.rtoRate)} of finished shipments, cancelled ${pctText(t.cancelRate)} of orders.` });
  const color = { good: C.good, bad: C.bad, warn: C.warn };
  return (
    <div style={{ ...card, padding: "16px 20px" }}>
      <SectionTitle title="Verdict" sub="Plain reading of the numbers below" />
      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        {lines.map((l, i) => (
          <div key={i} style={{ display: "flex", gap: "10px", alignItems: "flex-start", fontSize: "13px", color: C.ink, lineHeight: 1.5 }}>
            <span style={{ width: "8px", height: "8px", borderRadius: "50%", background: color[l.tone], marginTop: "6px", flexShrink: 0 }} />
            <span>{l.text}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Profit statement ────────────────────────────────────────────────────────

function Statement({ d }: { d: Diagnosis }) {
  const provider = useCourierProvider();
  const t = d.totals, a = d.assumptions;
  const rows: { label: string; value: number; note?: string; strong?: boolean; sign?: -1 | 1 }[] = [
    { label: "Revenue (delivered orders)", value: t.revenue, note: `${t.delivered} orders`, sign: 1 },
    { label: "Product + packaging", value: -t.productCost, note: d.product.unitCost !== null ? `₹${d.product.unitCost} + ₹${d.product.packaging} per unit` : "no cost set in Settings" },
    { label: `Shipping (${provider} passbook)`, value: -t.shipping, note: t.avgShippingPerShipped !== null ? `avg ${full(t.avgShippingPerShipped)} per finished order` : undefined },
    { label: `GST ${(a.gstRate * 100).toFixed(0)}%`, value: -t.gst },
    { label: `Transaction fee ${(a.txnFeeRate * 100).toFixed(1)}%`, value: -t.txnFee },
    { label: "Packaging lost on RTOs", value: -t.rtoPackaging, note: `₹${a.rtoPackaging} per RTO unit` },
    { label: "AI calls (answered)", value: -t.aiCost, note: `${t.aiCallsCod} COD + ${t.aiCallsNdr} NDR × ₹${a.aiCallCost}` },
    { label: "Profit before ads", value: t.profitBeforeAds, strong: true },
    { label: "Meta ads (mapped ad sets)", value: -t.adSpend, note: t.adCostPerOrder !== null ? `${full(t.adCostPerOrder)} per order` : undefined },
    { label: "Profit", value: t.profit, strong: true },
    { label: "Expected from open orders", value: t.expectedOpenProfit, note: `${t.open} open, ${full(t.openValue)}` },
    { label: "Expected total", value: t.expectedProfit, strong: true },
  ];
  return (
    <div style={{ ...card, padding: "16px 20px" }}>
      <SectionTitle title="Profit statement" sub="Fixed costs (rent, salaries, apps) are not split by product" />
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label} style={{ background: r.strong ? C.soft : undefined }}>
              <td style={{ ...td, textAlign: "left", fontWeight: r.strong ? 700 : 500, whiteSpace: "normal" }}>
                {r.label}
                {r.note && <div style={{ fontSize: "11px", color: C.faint, fontWeight: 400 }}>{r.note}</div>}
              </td>
              <td style={{ ...td, fontWeight: r.strong ? 800 : 600, color: r.strong ? (r.value >= 0 ? C.good : C.bad) : r.value < 0 ? C.dim : C.ink }}>{full(r.value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ── Trend ───────────────────────────────────────────────────────────────────

const tooltipStyle = { borderRadius: "10px", border: `1px solid ${C.border}`, fontSize: "12px" };

function Trend({ d, grain, setGrain }: { d: Diagnosis; grain: Grain; setGrain: (g: Grain) => void }) {
  const periods = useMemo(() => groupDays(d.daily, grain).map((p) => ({
    ...p,
    rtoRate: p.delivered + p.rto > 0 ? Math.round((p.rto / (p.delivered + p.rto)) * 1000) / 10 : null,
    cancelRate: p.orders > 0 ? Math.round((p.cancelled / p.orders) * 1000) / 10 : null,
    adPerOrder: p.orders > 0 ? Math.round(p.adSpend / p.orders) : null,
    revenue: Math.round(p.revenue), adSpend: Math.round(p.adSpend), profit: Math.round(p.profit),
  })), [d.daily, grain]);
  const be = d.totals.breakEvenAdCostPerOrder;
  return (
    <div style={{ ...card, padding: "16px 20px" }}>
      <SectionTitle
        title="Trend"
        sub="Orders by order date, ad spend by spend date. Recent periods still have open orders, so their profit and RTO are not final."
        right={<Segmented value={grain} onChange={setGrain} options={[{ id: "day", label: "Day" }, { id: "week", label: "Week" }, { id: "month", label: "Month" }]} />}
      />
      <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "18px" }}>
        <div>
          <div style={{ fontSize: "12px", fontWeight: 600, color: C.dim, marginBottom: "6px" }}>Orders by outcome</div>
          <ResponsiveContainer width="100%" height={240}>
            <ComposedChart data={periods} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={C.border} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={{ stroke: C.border }} minTickGap={12} />
              <YAxis tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={false} allowDecimals={false} />
              <Tooltip contentStyle={tooltipStyle} />
              <Legend wrapperStyle={{ fontSize: "11px" }} />
              <Bar dataKey="delivered" name="Delivered" stackId="o" fill={C.good} />
              <Bar dataKey="rto" name="RTO" stackId="o" fill={C.bad} />
              <Bar dataKey="cancelled" name="Cancelled" stackId="o" fill={C.warn} />
              <Bar dataKey="open" name="Open" stackId="o" fill={C.open} radius={[4, 4, 0, 0]} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div>
          <div style={{ fontSize: "12px", fontWeight: 600, color: C.dim, marginBottom: "6px" }}>Revenue, ad spend and profit (₹)</div>
          <ResponsiveContainer width="100%" height={240}>
            <ComposedChart data={periods} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={C.border} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={{ stroke: C.border }} minTickGap={12} />
              <YAxis tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={false} tickFormatter={(v: number) => money(v)} width={56} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v) => full(Number(v))} />
              <Legend wrapperStyle={{ fontSize: "11px" }} />
              <ReferenceLine y={0} stroke={C.faint} />
              <Bar dataKey="revenue" name="Revenue" fill={C.revenue} radius={[4, 4, 0, 0]} />
              <Bar dataKey="adSpend" name="Ad spend" fill={C.ads} radius={[4, 4, 0, 0]} />
              <Line dataKey="profit" name="Profit" stroke={C.ink} strokeWidth={2} dot={false} type="monotone" />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div>
          <div style={{ fontSize: "12px", fontWeight: 600, color: C.dim, marginBottom: "6px" }}>Ad cost per order (₹){be !== null ? " vs break-even" : ""}</div>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={periods} margin={{ top: 6, right: 6, left: -10, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={C.border} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={{ stroke: C.border }} minTickGap={12} />
              <YAxis tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={false} domain={[0, (max: number) => Math.ceil(Math.max(max, (be ?? 0) * 1.1) / 50) * 50]} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v) => full(Number(v))} />
              {be !== null && <ReferenceLine y={be} stroke={C.bad} strokeDasharray="5 4" label={{ value: `break-even ₹${be}`, position: "insideTopRight", fontSize: 11, fill: C.bad }} />}
              <Line dataKey="adPerOrder" name="Ad cost per order" stroke={C.ads} strokeWidth={2} dot={{ r: 2 }} connectNulls type="monotone" />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
        <div>
          <div style={{ fontSize: "12px", fontWeight: 600, color: C.dim, marginBottom: "6px" }}>RTO and cancellation rate (%)</div>
          <ResponsiveContainer width="100%" height={220}>
            <ComposedChart data={periods} margin={{ top: 6, right: 6, left: -18, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={C.border} vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={{ stroke: C.border }} minTickGap={12} />
              <YAxis tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={false} />
              <Tooltip contentStyle={tooltipStyle} formatter={(v) => `${v}%`} />
              <Legend wrapperStyle={{ fontSize: "11px" }} />
              <Line dataKey="rtoRate" name="RTO %" stroke={C.bad} strokeWidth={2} dot={{ r: 2 }} connectNulls type="monotone" />
              <Line dataKey="cancelRate" name="Cancelled %" stroke={C.warn} strokeWidth={2} dot={{ r: 2 }} connectNulls type="monotone" />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      <div style={{ overflowX: "auto", marginTop: "18px" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "900px" }}>
          <thead>
            <tr>
              {["Period", "Orders", "Delivered", "RTO", "RTO %", "Cancelled", "Open", "COD %", "Revenue", "Ad spend", "Ad / order", "Shipping", "AI calls", "Profit"].map((h, i) => (
                <th key={h} style={{ ...th, textAlign: i === 0 ? "left" : "right" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...periods].reverse().map((p) => (
              <tr key={p.key}>
                <td style={{ ...td, textAlign: "left", fontWeight: 600 }}>{p.label}</td>
                <td style={td}>{p.orders}</td>
                <td style={td}>{p.delivered}</td>
                <td style={td}>{p.rto}</td>
                <td style={{ ...td, color: (p.rtoRate ?? 0) > 30 ? C.bad : C.ink }}>{pctText(p.rtoRate)}</td>
                <td style={td}>{p.cancelled}</td>
                <td style={{ ...td, color: p.open ? C.warn : C.faint }}>{p.open}</td>
                <td style={td}>{p.orders ? `${Math.round((p.cod / p.orders) * 100)}%` : "—"}</td>
                <td style={td}>{full(p.revenue)}</td>
                <td style={td}>{full(p.adSpend)}</td>
                <td style={{ ...td, color: be !== null && (p.adPerOrder ?? 0) > be ? C.bad : C.ink }}>{p.adPerOrder !== null ? full(p.adPerOrder) : "—"}</td>
                <td style={td}>{full(p.shipping)}</td>
                <td style={td}>{full(p.aiCost)}</td>
                <td style={{ ...td, fontWeight: 700, color: p.profit >= 0 ? C.good : C.bad }}>{full(p.profit)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── COD vs prepaid ──────────────────────────────────────────────────────────

const PAYMENT_LABEL: Record<PaymentKind, string> = { COD: "COD", PARTIAL: "Partial Paid", PREPAID: "Prepaid" };

function PaymentSplit({ d }: { d: Diagnosis }) {
  const rows = (["COD", "PARTIAL", "PREPAID"] as const).map((k) => ({ k, s: d.byPayment[k] }));
  return (
    <div style={{ ...card, padding: "16px 20px" }}>
      <SectionTitle title="COD vs prepaid" sub="Profit before ads (ads are not split by payment type)" />
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "560px" }}>
          <thead>
            <tr>{["", "Orders", "Share", "Delivered", "RTO", "RTO %", "Cancelled", "Open", "Revenue", "Profit before ads", "Per order"].map((h, i) => <th key={h || i} style={{ ...th, textAlign: i === 0 ? "left" : "right" }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(({ k, s }) => (
              <tr key={k}>
                <td style={{ ...td, textAlign: "left", fontWeight: 700 }}>{PAYMENT_LABEL[k]}</td>
                <td style={td}>{s.orders}</td>
                <td style={td}>{d.totals.orders ? `${Math.round((s.orders / d.totals.orders) * 100)}%` : "—"}</td>
                <td style={td}>{s.delivered}</td>
                <td style={td}>{s.rto}</td>
                <td style={td}>{pctText(s.delivered + s.rto > 0 ? (s.rto / (s.delivered + s.rto)) * 100 : null)}</td>
                <td style={td}>{s.cancelled}</td>
                <td style={td}>{s.open}</td>
                <td style={td}>{full(s.revenue)}</td>
                <td style={{ ...td, fontWeight: 700, color: s.profitBeforeAds >= 0 ? C.good : C.bad }}>{full(s.profitBeforeAds)}</td>
                <td style={td}>{s.orders ? full(s.profitBeforeAds / s.orders) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── Ads ─────────────────────────────────────────────────────────────────────

function Ads({ d, onSaved }: { d: Diagnosis; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { setSel(new Set(d.adSets.filter((a) => a.selected).map((a) => a.name))); }, [d]);
  const chosen = d.adSets.filter((a) => a.selected);

  const save = async (adSets: string[] | null) => {
    setSaving(true); setErr(null);
    const r = await fetch("/api/diagnosis/adsets", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: d.product.key, adSets }) });
    const j = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(j.error ?? `HTTP ${r.status}`); return; }
    setEditing(false);
    onSaved();
  };

  return (
    <div style={{ ...card, padding: "16px 20px" }}>
      <SectionTitle
        title="Ads"
        sub={chosen.length
          ? `Counting ${chosen.length} ad set${chosen.length === 1 ? "" : "s"}: ${chosen.map((a) => a.name).join(", ")}${d.adSetsSaved ? "" : " (matched by name)"}`
          : "No ad set counted for this product yet"}
        right={<button onClick={() => setEditing(!editing)} style={{ border: `1px solid ${C.border}`, background: "#ffffff", color: C.ink, borderRadius: "10px", padding: "7px 12px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>{editing ? "Close" : "Choose ad sets"}</button>}
      />
      {editing && (
        <div style={{ border: `1px solid ${C.border}`, borderRadius: "12px", padding: "12px", marginBottom: "14px", background: C.soft }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ad sets…" style={{ width: "100%", border: `1px solid ${C.border}`, borderRadius: "10px", padding: "8px 12px", fontSize: "13px", marginBottom: "8px", boxSizing: "border-box" }} />
          <div style={{ maxHeight: "260px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "2px" }}>
            {d.adSets.filter((a) => !q || a.name.toLowerCase().includes(q.toLowerCase())).map((a) => (
              <label key={a.name} style={{ display: "flex", alignItems: "center", gap: "10px", padding: "6px 8px", borderRadius: "8px", cursor: "pointer", fontSize: "13px", color: C.ink, background: sel.has(a.name) ? "#ffffff" : "transparent" }}>
                <input type="checkbox" checked={sel.has(a.name)} onChange={() => { const n = new Set(sel); if (n.has(a.name)) n.delete(a.name); else n.add(a.name); setSel(n); }} />
                <span style={{ flex: 1, minWidth: 0 }}>{a.name}{a.auto && <span style={{ fontSize: "11px", color: C.faint }}> · name match</span>}</span>
                <span style={{ fontSize: "12px", color: C.dim }}>{full(a.spend)} · {fmtDay(a.firstDate)} – {fmtDay(a.lastDate)}</span>
              </label>
            ))}
          </div>
          <div style={{ display: "flex", gap: "8px", marginTop: "10px", flexWrap: "wrap" }}>
            <button disabled={saving} onClick={() => save([...sel])} style={{ background: C.accent, color: "#ffffff", border: "none", borderRadius: "10px", padding: "8px 14px", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}>{saving ? "Saving…" : "Save"}</button>
            {d.adSetsSaved && <button disabled={saving} onClick={() => save(null)} style={{ background: "#ffffff", color: C.ink, border: `1px solid ${C.border}`, borderRadius: "10px", padding: "8px 14px", fontSize: "13px", fontWeight: 600, cursor: "pointer" }}>Back to name match</button>}
            {err && <span style={{ color: C.bad, fontSize: "12px", alignSelf: "center" }}>{err}</span>}
          </div>
        </div>
      )}
      {d.ads.length > 0 ? (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "640px" }}>
            <thead><tr>{["Ad", "Ad set", "Spend", "Meta purchases", "Cost / purchase", "Running", "Status"].map((h, i) => <th key={h} style={{ ...th, textAlign: i < 2 ? "left" : "right" }}>{h}</th>)}</tr></thead>
            <tbody>
              {d.ads.map((a) => {
                const best = d.ads.filter((x) => x.costPerPurchase !== null && x.spend >= 3000).sort((x, y) => (x.costPerPurchase ?? 0) - (y.costPerPurchase ?? 0))[0];
                return (
                  <tr key={a.adSet + a.ad}>
                    <td style={{ ...td, textAlign: "left", fontWeight: 600 }}>{a.ad}{best && best.ad === a.ad && best.adSet === a.adSet && <span style={{ marginLeft: "6px", fontSize: "11px", color: C.gold, fontWeight: 700 }}>best</span>}</td>
                    <td style={{ ...td, textAlign: "left", color: C.dim }}>{a.adSet}</td>
                    <td style={td}>{full(a.spend)}</td>
                    <td style={td}>{a.purchases}</td>
                    <td style={td}>{a.costPerPurchase !== null ? full(a.costPerPurchase) : "—"}</td>
                    <td style={{ ...td, color: C.dim }}>{fmtDay(a.firstDate)} – {fmtDay(a.lastDate)}</td>
                    <td style={{ ...td, color: a.status === "ACTIVE" ? C.good : C.faint }}>{a.status.toLowerCase()}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p style={{ fontSize: "11px", color: C.faint, margin: "8px 0 0" }}>Meta purchases are Meta&apos;s own count and can include other products in the same cart.</p>
        </div>
      ) : (
        <p style={{ fontSize: "13px", color: C.faint, margin: 0 }}>No ad spend in this period for the chosen ad sets.</p>
      )}
    </div>
  );
}

// ── Where it fails ──────────────────────────────────────────────────────────

function Breakdown({ title, rows, nameKey }: { title: string; rows: { name: string; total: number; delivered: number; rto: number; rtoRate: number | null }[]; nameKey: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 10);
  return (
    <div style={{ ...card, padding: "16px 20px", minWidth: 0 }}>
      <SectionTitle title={title} sub="Shipped orders only" />
      <table style={{ width: "100%", borderCollapse: "collapse" }}>
        <thead><tr>{[nameKey, "Shipped", "Delivered", "RTO", "RTO %"].map((h, i) => <th key={h} style={{ ...th, textAlign: i === 0 ? "left" : "right" }}>{h}</th>)}</tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.name}>
              <td style={{ ...td, textAlign: "left", whiteSpace: "normal" }}>{r.name}</td>
              <td style={td}>{r.total}</td>
              <td style={td}>{r.delivered}</td>
              <td style={td}>{r.rto}</td>
              <td style={{ ...td, fontWeight: 600, color: (r.rtoRate ?? 0) > 35 ? C.bad : (r.rtoRate ?? 0) > 20 ? C.warn : C.ink }}>{pctText(r.rtoRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > 10 && <button onClick={() => setAll(!all)} style={{ marginTop: "8px", border: "none", background: "none", color: C.accent, fontSize: "12px", fontWeight: 600, cursor: "pointer", padding: 0 }}>{all ? "Show top 10" : `Show all ${rows.length}`}</button>}
    </div>
  );
}

// ── Orders ──────────────────────────────────────────────────────────────────

const OUTCOME_LABEL: Record<string, { text: string; color: string }> = {
  delivered: { text: "Delivered", color: C.good }, rto: { text: "RTO", color: C.bad }, cancelled: { text: "Cancelled", color: C.warn },
  not_shipped: { text: "Not shipped", color: C.faint }, in_transit: { text: "In transit", color: C.revenue }, ndr: { text: "NDR", color: C.warn },
};

function Orders({ orders }: { orders: DiagnosisOrder[] }) {
  const [f, setF] = useState<"all" | "delivered" | "rto" | "cancelled" | "open">("all");
  const [n, setN] = useState(50);
  const list = orders.filter((o) => f === "all" || o.outcome === f);
  return (
    <div style={{ ...card, padding: "16px 20px" }}>
      <SectionTitle
        title="Orders"
        sub="Profit before ads, per order"
        right={<Segmented value={f} onChange={(v) => { setF(v); setN(50); }} options={[{ id: "all", label: "All" }, { id: "delivered", label: "Delivered" }, { id: "rto", label: "RTO" }, { id: "cancelled", label: "Cancelled" }, { id: "open", label: "Open" }]} />}
      />
      <div style={{ overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "760px" }}>
          <thead><tr>{["Order", "Date", "Payment", "Outcome", "Units", "Value", "Shipping", "AI calls", "Profit before ads", "State", "Courier"].map((h, i) => <th key={h} style={{ ...th, textAlign: i < 4 || i > 8 ? "left" : "right" }}>{h}</th>)}</tr></thead>
          <tbody>
            {list.slice(0, n).map((o) => {
              const l = OUTCOME_LABEL[o.stage ?? o.outcome];
              return (
                <tr key={o.name}>
                  <td style={{ ...td, textAlign: "left", fontWeight: 600 }}>{o.name}</td>
                  <td style={{ ...td, textAlign: "left", color: C.dim }}>{fmtDay(o.date)}</td>
                  <td style={{ ...td, textAlign: "left" }}>{PAYMENT_LABEL[o.paymentType]}</td>
                  <td style={{ ...td, textAlign: "left", color: l.color, fontWeight: 600 }}>{l.text}</td>
                  <td style={td}>{o.units}</td>
                  <td style={td}>{full(o.value)}</td>
                  <td style={td}>{full(o.shipping)}</td>
                  <td style={td}>{o.aiCalls || "—"}</td>
                  <td style={{ ...td, fontWeight: 600, color: o.profitBeforeAds >= 0 ? C.good : C.bad }}>{full(o.profitBeforeAds)}</td>
                  <td style={{ ...td, textAlign: "left", color: C.dim }}>{o.state ?? "—"}</td>
                  <td style={{ ...td, textAlign: "left", color: C.dim }}>{o.courier ?? "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.length > n && <button onClick={() => setN(n + 100)} style={{ marginTop: "10px", border: `1px solid ${C.border}`, background: "#ffffff", color: C.ink, borderRadius: "10px", padding: "7px 12px", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>Show more ({list.length - n} left)</button>}
    </div>
  );
}

// ── Page ────────────────────────────────────────────────────────────────────

export default function DiagnosisPage() {
  const provider = useCourierProvider();
  const [products, setProducts] = useState<DiagnosisProduct[]>([]);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [range, setRange] = useState<{ since: string; until: string } | null>(null);
  const [data, setData] = useState<Diagnosis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [grain, setGrain] = useState<Grain>("week");
  const [reload, setReload] = useState(0);

  useEffect(() => {
    fetch("/api/diagnosis/products")
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); return j.products as DiagnosisProduct[]; })
      .then((ps) => {
        setProducts(ps);
        let saved: string | null = null;
        try { saved = localStorage.getItem("diagnosis:product"); } catch {}
        const fromUrl = new URLSearchParams(window.location.search).get("product");
        const pick = [fromUrl, saved].find((k) => k && ps.some((p) => p.key === k)) ?? ps[0]?.key ?? null;
        setKey(pick);
      })
      .catch((e) => setProductsError(e instanceof Error ? e.message : String(e)));
  }, []);

  const handleRange = useCallback((since: string, until: string) => setRange({ since, until }), []);

  const choose = (k: string) => {
    setKey(k);
    try { localStorage.setItem("diagnosis:product", k); } catch {}
    const u = new URL(window.location.href);
    u.searchParams.set("product", k);
    window.history.replaceState(null, "", u.toString());
  };

  useEffect(() => {
    if (!key || !range) return;
    let cancelled = false;
    setLoading(true); setError(null);
    const qs = new URLSearchParams({ key, since: range.since, until: range.until });
    fetch(`/api/diagnosis?${qs}`)
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`); return j as Diagnosis; })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [key, range, reload]);

  const t = data?.totals;
  const states = useMemo(() => (data?.states ?? []).map((s) => ({ name: s.state, total: s.orders, delivered: s.delivered, rto: s.rto, rtoRate: s.rtoRate })), [data]);
  const couriers = useMemo(() => (data?.couriers ?? []).map((c) => ({ name: c.courier, total: c.shipped, delivered: c.delivered, rto: c.rto, rtoRate: c.rtoRate })), [data]);

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1400px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "18px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: C.ink, margin: 0 }}>Diagnosis</h1>
          <p style={{ fontSize: "13px", color: C.faint, marginTop: "4px" }}>One product, every number: orders, RTO, COD vs prepaid, costs, ads and profit</p>
        </div>
        <DateRangePicker defaultPreset="all" onChange={handleRange} />
      </div>

      <div style={{ display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap", marginBottom: "18px" }}>
        <ProductPicker products={products} value={key} onChange={choose} />
        {data?.product.firstOrder && <span style={{ fontSize: "12px", color: C.dim }}>First order {fmtDay(data.product.firstOrder)}{data.product.status ? ` · ${data.product.status.toLowerCase()} on Shopify` : ""}</span>}
      </div>

      {productsError && <div style={{ ...card, padding: "14px 18px", color: C.bad, fontSize: "13px", marginBottom: "16px" }}>Couldn&apos;t load products: {productsError}</div>}
      {error && <div style={{ ...card, padding: "14px 18px", color: C.bad, fontSize: "13px", marginBottom: "16px" }}>Couldn&apos;t load diagnosis: {error}</div>}

      {!data ? (
        <div style={{ ...card, padding: "60px", textAlign: "center", color: C.faint, fontSize: "13px" }}>{loading || !productsError ? "Diagnosing…" : "Pick a product."}</div>
      ) : t && t.orders === 0 ? (
        <div style={{ ...card, padding: "60px", textAlign: "center", color: C.faint, fontSize: "13px" }}>No orders of this product in this period.</div>
      ) : t && (
        <div style={{ display: "flex", flexDirection: "column", gap: "18px", opacity: loading ? 0.6 : 1, transition: "opacity 0.2s" }}>
          <div className="grid-2-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: "14px" }}>
            <StatTile label="Profit" value={money(t.profit)} sub={`${t.profitPerOrder !== null ? full(t.profitPerOrder) : "—"} per order · expected ${money(t.expectedProfit)}`} accent={t.profit >= 0 ? C.good : C.bad} />
            <StatTile label="Orders" value={t.orders.toLocaleString("en-IN")} sub={`${t.units} units · avg ${t.avgOrderValue !== null ? full(t.avgOrderValue) : "—"}`} accent={C.accent} />
            <StatTile label="Revenue" value={money(t.revenue)} sub={`${t.delivered} delivered orders`} accent={C.revenue} />
            <StatTile label="Ad spend" value={money(t.adSpend)} sub={`${t.adCostPerOrder !== null ? full(t.adCostPerOrder) : "—"} per order · break-even ${t.breakEvenAdCostPerOrder !== null ? full(t.breakEvenAdCostPerOrder) : "—"}`} accent={C.ads} />
          </div>
          <div className="grid-2-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: "14px" }}>
            <StatTile label="Delivered" value={t.delivered} sub={`${pctText(t.deliveryRate)} of finished`} accent={C.good} />
            <StatTile label="RTO" value={t.rto} sub={`${pctText(t.rtoRate)} of finished`} accent={C.bad} />
            <StatTile label="Cancelled" value={t.cancelled} sub={`${pctText(t.cancelRate)} of orders`} accent={C.warn} />
            <StatTile label="Open" value={t.open} sub={`${t.openNotShipped} not shipped · ${t.openInTransit} in transit · ${t.openNdr} NDR`} accent={C.open} />
            <StatTile label="COD / Partial Paid / Prepaid" value={`${data.byPayment.COD.orders} / ${data.byPayment.PARTIAL.orders} / ${data.byPayment.PREPAID.orders}`} sub={`${t.orders ? Math.round((data.byPayment.COD.orders / t.orders) * 100) : 0}% COD · ${t.aiCalls} AI calls`} accent={C.gold} />
          </div>

          <Verdict d={data} />

          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.4fr)", gap: "18px", alignItems: "start" }}>
            <Statement d={data} />
            <div style={{ display: "flex", flexDirection: "column", gap: "18px", minWidth: 0 }}>
              <PaymentSplit d={data} />
              <Ads d={data} onSaved={() => setReload((n) => n + 1)} />
            </div>
          </div>

          <Trend d={data} grain={grain} setGrain={setGrain} />

          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "18px", alignItems: "start" }}>
            <Breakdown title="RTO by state" rows={states} nameKey="State" />
            <Breakdown title="RTO by courier" rows={couriers} nameKey="Courier" />
          </div>

          <Orders orders={data.orders} />

          <p style={{ fontSize: "11px", color: C.faint, margin: 0, lineHeight: 1.6 }}>
            How it is counted: revenue is delivered orders at what the customer paid. RTO comes from the {provider} passbook (or the shipment status when not charged yet); the product returns to stock and only packaging is lost. Shipping is the actual passbook charge per order. Ad spend is the chosen Meta ad sets, without GST on ads, like the P&amp;L page. Orders with other products count this product&apos;s share. Rent, salaries and apps are not included.
          </p>
        </div>
      )}
    </div>
  );
}
