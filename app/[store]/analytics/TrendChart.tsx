"use client";
import { useMemo, useState } from "react";
import { ComposedChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer } from "recharts";
import { inr } from "@/lib/format";
import { dailyPnl, type DailyPnlRow } from "@/lib/pnlDaily";
import { C, card, shortInr, bucketKey, bucketLabel, spanLabel, autoGrain, rangeDates, fullDays, GrainPicker, type Grain, type Source } from "./shared";

// Analytics → Sales, Profit & RTO over time (2026-09-30). One line per metric
// on one ₹ axis; any metric can be switched off to compare the others. Every
// day uses the P&L statement's own formula (lib/pnlDaily.ts) on the same data
// the P&L page loads, with Shopify net sales per day, so any period on the
// chart adds up to the P&L statement for that period. Data comes from
// ./shared's useAnalyticsSource (loaded once by the page for all cards).

type MetricKey = "sales" | "profit" | "rto";

// Dataviz categorical slots 1-3, fixed per metric so a colour never moves
// when another metric is switched off.
const METRICS: { key: MetricKey; label: string; color: string; hint: string }[] = [
  { key: "sales", label: "Net sales", color: "#2a78d6", hint: "Shopify net sales (after discounts and cancellations, ex-GST), as on the P&L" },
  { key: "profit", label: "Profit", color: "#eb6834", hint: "Net profit / loss, as on the P&L statement" },
  { key: "rto", label: "RTO", color: "#1baf7a", hint: "RTO revenue reversal: order value of RTOs, on the day the RTO is charged (as on the P&L)" },
];

interface Point { key: string; label: string; from: string; to: string; fullDays: number; sales: number; profit: number; rto: number; orders: number; rtoCount: number; days: number }

function TrendTooltip({ active, payload, shown }: { active?: boolean; payload?: { payload: Point }[]; shown: Set<MetricKey> }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const rows: { m: (typeof METRICS)[number]; value: string; sub?: string }[] = [];
  for (const m of METRICS) {
    if (!shown.has(m.key)) continue;
    if (m.key === "sales") rows.push({ m, value: inr(p.sales), sub: `${p.orders} order${p.orders === 1 ? "" : "s"}` });
    if (m.key === "profit") rows.push({ m, value: `${p.profit >= 0 ? "+" : ""}${inr(p.profit)}`, sub: p.sales > 0 ? `${((p.profit / p.sales) * 100).toFixed(0)}% of sales` : undefined });
    if (m.key === "rto") rows.push({ m, value: inr(p.rto), sub: `${p.rtoCount} RTO${p.rtoCount === 1 ? "" : "s"}` });
  }
  return (
    <div style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "10px", padding: "10px 12px", boxShadow: "0 4px 14px rgba(16,26,51,0.12)", fontSize: "12px", minWidth: "170px" }}>
      <div style={{ fontWeight: 700, color: C.ink, marginBottom: "6px" }}>
        {spanLabel(p.from, p.to)}
        {p.days < p.fullDays && <span style={{ fontWeight: 500, color: C.faint, fontSize: "11px" }}> · {p.days} of {p.fullDays} days</span>}
      </div>
      {rows.map(({ m, value, sub }) => (
        <div key={m.key} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "2px 0" }}>
          <span style={{ width: "10px", height: "3px", borderRadius: "2px", background: m.color, flexShrink: 0 }} />
          <span style={{ color: C.dim, flex: 1 }}>{m.label}</span>
          <span style={{ color: C.ink, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{value}</span>
          {sub && <span style={{ color: C.faint, fontSize: "11px" }}>{sub}</span>}
        </div>
      ))}
    </div>
  );
}

export default function TrendChart({ store, range, src, error }: { store: string; range: { since: string; until: string } | null; src: Source | null; error: string }) {
  const [shown, setShown] = useState<Set<MetricKey>>(new Set(["sales", "profit", "rto"]));
  const [grainChoice, setGrainChoice] = useState<Grain | "auto">("auto");

  const view = useMemo(() => {
    if (!src || !range) return null;
    // "All-time" asks from 2000-01-01; start at the brand's real start instead.
    const dates = rangeDates(store, src.orders, range);
    if (dates.length === 0) return { points: [], totals: { sales: 0, profit: 0, rto: 0, orders: 0, rtoCount: 0 }, grain: "day" as Grain };
    // No daysInMonth: each day takes its own month's share of monthly costs,
    // so a calendar month adds up to the P&L statement for that month.
    const rows: DailyPnlRow[] = dailyPnl({
      store,
      dates,
      orders: src.orders,
      metaSpendByDate: Object.fromEntries(src.daily.map((d) => [d.date, d.metaSpend])),
      shipments: src.shipments,
      walletTx: src.walletTx,
      productCosts: src.productCosts,
      settings: src.settings,
      salesByDate: src.salesByDate,
      orderByName: new Map(src.orders.map((o) => [o.name, o])),
      aiCallsByDate: src.aiCallsByDate,
    });
    const grain = grainChoice === "auto" ? autoGrain(dates.length) : grainChoice;
    const byKey = new Map<string, Point>();
    for (const r of rows) {
      const key = bucketKey(r.date, grain);
      let p = byKey.get(key);
      if (!p) { p = { key, label: bucketLabel(key, grain), from: r.date, to: r.date, fullDays: fullDays(key, grain), sales: 0, profit: 0, rto: 0, orders: 0, rtoCount: 0, days: 0 }; byKey.set(key, p); }
      p.to = r.date; p.sales += r.netSales; p.profit += r.profit; p.rto += r.rtoValue; p.orders += r.orders; p.rtoCount += r.rtoCount; p.days++;
    }
    const raw = [...byKey.values()];
    // Totals from unrounded values so they match the P&L to the rupee.
    const totals = raw.reduce((t, p) => ({ sales: t.sales + p.sales, profit: t.profit + p.profit, rto: t.rto + p.rto, orders: t.orders + p.orders, rtoCount: t.rtoCount + p.rtoCount }), { sales: 0, profit: 0, rto: 0, orders: 0, rtoCount: 0 });
    const points = raw.map((p) => ({ ...p, sales: Math.round(p.sales), profit: Math.round(p.profit), rto: Math.round(p.rto) }));
    return { points, totals, grain };
  }, [src, range, store, grainChoice]);

  const toggle = (k: MetricKey) => setShown((prev) => {
    const next = new Set(prev);
    if (next.has(k)) { if (next.size > 1) next.delete(k); } else next.add(k);
    return next;
  });

  const totalFor = (k: MetricKey): { value: string; sub: string } => {
    const t = view!.totals;
    if (k === "sales") return { value: inr(t.sales), sub: `${t.orders.toLocaleString("en-IN")} orders` };
    if (k === "profit") return { value: `${t.profit >= 0 ? "+" : ""}${inr(t.profit)}`, sub: t.sales > 0 ? `${((t.profit / t.sales) * 100).toFixed(1)}% of sales` : "—" };
    return { value: inr(t.rto), sub: `${t.rtoCount} RTO${t.rtoCount === 1 ? "" : "s"}` };
  };

  const hasNegative = view?.points.some((p) => shown.has("profit") && p.profit < 0) ?? false;
  const manyPoints = (view?.points.length ?? 0) > 45;

  return (
    <div style={{ ...card, padding: "18px 20px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap", marginBottom: "14px" }}>
        <div>
          <div style={{ fontSize: "15px", fontWeight: 700, color: C.ink }}>Sales, Profit &amp; RTO</div>
          <div style={{ fontSize: "12px", color: C.faint, marginTop: "3px" }}>Click a metric to hide or show it. Same figures as the P&amp;L statement for the same period.</div>
          {src && !src.salesByDate && (
            <div style={{ fontSize: "12px", color: C.bad, marginTop: "4px" }}>Shopify sales are unavailable right now, so net sales use order totals and won&apos;t match the P&amp;L exactly.</div>
          )}
        </div>
        <GrainPicker value={grainChoice} onChange={setGrainChoice} autoGrainNow={view?.grain} />
      </div>

      {error ? (
        <div style={{ padding: "40px", textAlign: "center", color: C.bad, fontSize: "13px" }}>Couldn&apos;t load trend data: {error}</div>
      ) : !view ? (
        <div style={{ padding: "60px", textAlign: "center", color: C.faint, fontSize: "13px" }}>Loading sales, profit and RTO…</div>
      ) : (
        <>
          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "10px", marginBottom: "16px" }}>
            {METRICS.map((m) => {
              const on = shown.has(m.key);
              const t = totalFor(m.key);
              return (
                <button key={m.key} onClick={() => toggle(m.key)} aria-pressed={on} title={on && shown.size === 1 ? "At least one metric stays on" : m.hint}
                  style={{ textAlign: "left", padding: "12px 14px", borderRadius: "12px", cursor: "pointer", background: on ? "#ffffff" : "#f7f8fb", border: `1px solid ${on ? "#d6dbe6" : C.border}`, opacity: on ? 1 : 0.55, transition: "opacity 0.15s, background 0.15s" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", fontWeight: 600, color: C.dim }}>
                    <span aria-hidden style={{ width: "14px", height: "14px", borderRadius: "4px", border: `2px solid ${m.color}`, background: on ? m.color : "transparent", display: "inline-flex", alignItems: "center", justifyContent: "center", color: "#ffffff", fontSize: "10px", lineHeight: 1 }}>{on ? "✓" : ""}</span>
                    {m.label}
                  </div>
                  <div style={{ fontSize: "20px", fontWeight: 800, color: m.key === "profit" && view.totals.profit < 0 ? C.bad : C.ink, marginTop: "6px", fontVariantNumeric: "tabular-nums" }}>{t.value}</div>
                  <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>{t.sub}</div>
                </button>
              );
            })}
          </div>

          <div style={{ height: "320px" }}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={view.points} margin={{ top: 8, right: 24, bottom: 4, left: 8 }}>
                <CartesianGrid stroke="#eef0f5" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={{ stroke: C.border }} interval="preserveStartEnd" minTickGap={24} />
                <YAxis tickFormatter={shortInr} tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={false} width={62} />
                {hasNegative && <ReferenceLine y={0} stroke="#8a94aa" strokeDasharray="4 4" />}
                <Tooltip content={<TrendTooltip shown={shown} />} cursor={{ stroke: "#d6dbe6", strokeWidth: 1 }} />
                {METRICS.filter((m) => shown.has(m.key)).map((m) => (
                  <Line key={m.key} type="monotone" dataKey={m.key} name={m.label} stroke={m.color} strokeWidth={2}
                    dot={manyPoints ? false : { r: 3, strokeWidth: 2, stroke: "#ffffff", fill: m.color }}
                    activeDot={{ r: 5, strokeWidth: 2, stroke: "#ffffff" }} isAnimationActive={false} />
                ))}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
          {view.points.length === 1 && (
            <div style={{ fontSize: "12px", color: C.faint, marginTop: "6px", textAlign: "center" }}>One {view.grain} in this range, so there is a single point. Pick a longer range to see a trend.</div>
          )}
        </>
      )}
    </div>
  );
}
