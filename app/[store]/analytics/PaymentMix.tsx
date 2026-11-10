"use client";
import { useMemo, useState } from "react";
import { ComposedChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import { inr } from "@/lib/format";
import {
  C, card, shortInr, bucketKey, bucketLabel, spanLabel, autoGrain, rangeDates, fullDays, GrainPicker, orderFacts,
  makeProductLookup, Thumb, pct, type Grain, type Source, type Payment, type ProductInfo,
} from "./shared";

// Analytics → Prepaid vs COD (2026-10-01): how many orders were prepaid and
// how many cash on delivery, over time and per product. Orders placed in the
// page's range, cancelled-before-shipping excluded; payment type and RTO
// rules are in ./shared's orderFacts().

// Dataviz categorical slots 1-3, fixed per payment type. Partial Paid =
// COD with the PPCOD tag (lib/paymentType.ts).
const TYPES: { key: Payment; label: string; color: string }[] = [
  { key: "prepaid", label: "Prepaid", color: "#2a78d6" },
  { key: "partial", label: "Partial Paid", color: "#1baf7a" },
  { key: "cod", label: "COD", color: "#eb6834" },
];

type Measure = "orders" | "value";
interface Point { key: string; label: string; from: string; to: string; days: number; fullDays: number; prepaid: number; partial: number; cod: number; prepaidValue: number; partialValue: number; codValue: number }
interface Stat { orders: number; value: number; delivered: number; rto: number }
interface ProductRow extends ProductInfo { orders: number; prepaid: number; partial: number; cod: number }
type SortKey = "orders" | "prepaid" | "partial" | "cod" | "share";
const emptyStat = (): Stat => ({ orders: 0, value: 0, delivered: 0, rto: 0 });

function MixTooltip({ active, payload, measure }: { active?: boolean; payload?: { payload: Point }[]; measure: Measure }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  const total = p.prepaid + p.partial + p.cod;
  return (
    <div style={{ background: "#ffffff", border: `1px solid ${C.border}`, borderRadius: "10px", padding: "10px 12px", boxShadow: "0 4px 14px rgba(16,26,51,0.12)", fontSize: "12px", minWidth: "180px" }}>
      <div style={{ fontWeight: 700, color: C.ink, marginBottom: "6px" }}>
        {spanLabel(p.from, p.to)}
        {p.days < p.fullDays && <span style={{ fontWeight: 500, color: C.faint, fontSize: "11px" }}> · {p.days} of {p.fullDays} days</span>}
      </div>
      {TYPES.map((t) => {
        const n = p[t.key];
        const v = p[`${t.key}Value`];
        return (
          <div key={t.key} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "2px 0" }}>
            <span style={{ width: "10px", height: "10px", borderRadius: "3px", background: t.color, flexShrink: 0 }} />
            <span style={{ color: C.dim, flex: 1 }}>{t.label}</span>
            <span style={{ color: C.ink, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{measure === "orders" ? n : inr(v)}</span>
            <span style={{ color: C.faint, fontSize: "11px" }}>{measure === "orders" ? `${pct(n, total)} · ${inr(v)}` : `${n} orders`}</span>
          </div>
        );
      })}
    </div>
  );
}

export default function PaymentMix({ store, range, src, products }: { store: string; range: { since: string; until: string } | null; src: Source | null; products: ProductInfo[] }) {
  const [grainChoice, setGrainChoice] = useState<Grain | "auto">("auto");
  const [measure, setMeasure] = useState<Measure>("orders");
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "orders", dir: -1 });
  const [showAll, setShowAll] = useState(false);

  const view = useMemo(() => {
    if (!src || !range) return null;
    const dates = rangeDates(store, src.orders, range);
    const inRange = new Set(dates);
    const facts = orderFacts(src).filter((f) => inRange.has(f.date));
    const grain = grainChoice === "auto" ? autoGrain(dates.length) : grainChoice;

    const byKey = new Map<string, Point>();
    for (const d of dates) {
      const key = bucketKey(d, grain);
      let p = byKey.get(key);
      if (!p) { p = { key, label: bucketLabel(key, grain), from: d, to: d, days: 0, fullDays: fullDays(key, grain), prepaid: 0, partial: 0, cod: 0, prepaidValue: 0, partialValue: 0, codValue: 0 }; byKey.set(key, p); }
      p.to = d; p.days++;
    }
    const stats: Record<Payment, Stat> = { prepaid: emptyStat(), partial: emptyStat(), cod: emptyStat() };
    const lookup = makeProductLookup(products);
    const byProduct = new Map<string, ProductRow>();
    for (const f of facts) {
      const p = byKey.get(bucketKey(f.date, grain))!;
      p[f.payment]++; p[`${f.payment}Value`] += f.value;
      const st = stats[f.payment];
      st.orders++; st.value += f.value;
      if (f.outcome === "delivered") st.delivered++;
      if (f.outcome === "rto") st.rto++;
      // An order counts once for every product in it.
      const seen = new Set<string>();
      for (const li of f.lineItems) {
        const info = lookup(li);
        if (seen.has(info.key)) continue;
        seen.add(info.key);
        let r = byProduct.get(info.key);
        if (!r) { r = { ...info, orders: 0, prepaid: 0, partial: 0, cod: 0 }; byProduct.set(info.key, r); }
        r.orders++;
        r[f.payment]++;
      }
    }
    return { points: [...byKey.values()], stats, productRows: [...byProduct.values()], grain, total: facts.length };
  }, [src, range, store, grainChoice, products]);

  const rows = useMemo(() => {
    if (!view) return [];
    const val = (r: ProductRow) => (sort.key === "share" ? (r.orders ? r.prepaid / r.orders : 0) : r[sort.key]);
    return [...view.productRows].sort((a, b) => (val(a) - val(b)) * sort.dir || b.orders - a.orders);
  }, [view, sort]);

  if (!src) return null;
  const visible = showAll ? rows : rows.slice(0, 10);
  const th = (label: string, key?: SortKey) => (
    <th key={label} onClick={key ? () => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : -1 })) : undefined}
      style={{ textAlign: key ? "right" : "left", padding: "9px 12px", fontSize: "11px", fontWeight: 600, color: C.faint, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap", cursor: key ? "pointer" : "default", userSelect: "none" }}>
      {label}{key && sort.key === key ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
    </th>
  );

  return (
    <div style={{ ...card, padding: "18px 20px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap", marginBottom: "14px" }}>
        <div>
          <div style={{ fontSize: "15px", fontWeight: 700, color: C.ink }}>Prepaid vs COD</div>
          <div style={{ fontSize: "12px", color: C.faint, marginTop: "3px" }}>Orders placed in the period; orders cancelled before shipping are excluded. Part-paid COD (PPCOD) shows as Partial Paid.</div>
        </div>
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <div role="group" aria-label="Measure" style={{ display: "inline-flex", gap: "2px", padding: "3px", background: C.soft, border: `1px solid ${C.border}`, borderRadius: "10px" }}>
            {(["orders", "value"] as const).map((m) => (
              <button key={m} onClick={() => setMeasure(m)} aria-pressed={measure === m}
                style={{ padding: "5px 10px", borderRadius: "7px", border: "none", cursor: "pointer", fontSize: "12px", fontWeight: measure === m ? 600 : 500, background: measure === m ? "#ffffff" : "transparent", color: measure === m ? "#4a54e1" : C.dim, boxShadow: measure === m ? "0 1px 2px rgba(16,26,51,0.08)" : "none" }}>
                {m === "orders" ? "Orders" : "Value"}
              </button>
            ))}
          </div>
          <GrainPicker value={grainChoice} onChange={setGrainChoice} autoGrainNow={view?.grain} />
        </div>
      </div>

      {!view ? (
        <div style={{ padding: "40px", textAlign: "center", color: C.faint, fontSize: "13px" }}>Loading…</div>
      ) : (
        <>
          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "10px", marginBottom: "16px" }}>
            {TYPES.map((t) => {
              const s = view.stats[t.key];
              return (
                <div key={t.key} style={{ padding: "12px 14px", borderRadius: "12px", border: `1px solid ${C.border}` }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", fontWeight: 600, color: C.dim }}>
                    <span style={{ width: "10px", height: "10px", borderRadius: "3px", background: t.color }} />{t.label}
                  </div>
                  <div style={{ display: "flex", alignItems: "baseline", gap: "8px", marginTop: "6px" }}>
                    <span style={{ fontSize: "20px", fontWeight: 800, color: C.ink, fontVariantNumeric: "tabular-nums" }}>{s.orders.toLocaleString("en-IN")}</span>
                    <span style={{ fontSize: "13px", fontWeight: 600, color: C.dim }}>{pct(s.orders, view.total)} of orders</span>
                  </div>
                  <div style={{ fontSize: "11px", color: C.faint, marginTop: "2px" }}>
                    {inr(s.value)} · RTO rate {pct(s.rto, s.delivered + s.rto)} ({s.rto} RTO / {s.delivered} delivered)
                  </div>
                </div>
              );
            })}
          </div>

          <div style={{ height: "260px" }}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={view.points} margin={{ top: 8, right: 24, bottom: 4, left: 8 }} barCategoryGap="20%">
                <CartesianGrid stroke="#eef0f5" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={{ stroke: C.border }} interval="preserveStartEnd" minTickGap={24} />
                <YAxis tickFormatter={measure === "orders" ? undefined : shortInr} allowDecimals={false} tick={{ fontSize: 11, fill: C.faint }} tickLine={false} axisLine={false} width={measure === "orders" ? 40 : 62} />
                <Tooltip content={<MixTooltip measure={measure} />} cursor={{ fill: "rgba(16,26,51,0.04)" }} />
                {TYPES.map((t, i) => (
                  <Bar key={t.key} dataKey={measure === "orders" ? t.key : `${t.key}Value`} name={t.label} stackId="mix" fill={t.color}
                    stroke="#ffffff" strokeWidth={1} radius={i === TYPES.length - 1 ? [4, 4, 0, 0] : [0, 0, 0, 0]} isAnimationActive={false} />
                ))}
              </ComposedChart>
            </ResponsiveContainer>
          </div>

          <div style={{ fontSize: "13px", fontWeight: 700, color: C.ink, margin: "18px 0 8px" }}>By product</div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
              <thead>
                <tr>{th("Product")}{th("Orders", "orders")}{th("Prepaid", "prepaid")}{th("Partial Paid", "partial")}{th("COD", "cod")}{th("Prepaid share", "share")}</tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.key} style={{ borderBottom: `1px solid ${C.border}` }}>
                    <td style={{ padding: "8px 12px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: "220px" }}>
                        <Thumb url={r.imageUrl} />
                        <span style={{ color: C.ink, fontWeight: 500 }}>{r.title}</span>
                      </div>
                    </td>
                    <td style={{ padding: "8px 12px", textAlign: "right", color: C.ink, fontWeight: 600, fontVariantNumeric: "tabular-nums" }}>{r.orders}</td>
                    <td style={{ padding: "8px 12px", textAlign: "right", color: C.dim, fontVariantNumeric: "tabular-nums" }}>{r.prepaid}</td>
                    <td style={{ padding: "8px 12px", textAlign: "right", color: C.dim, fontVariantNumeric: "tabular-nums" }}>{r.partial}</td>
                    <td style={{ padding: "8px 12px", textAlign: "right", color: C.dim, fontVariantNumeric: "tabular-nums" }}>{r.cod}</td>
                    <td style={{ padding: "8px 12px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px", justifyContent: "flex-end" }}>
                        <div aria-hidden style={{ display: "flex", width: "90px", height: "8px", borderRadius: "4px", overflow: "hidden", background: C.soft, gap: "2px" }}>
                          {TYPES.map((t) => r[t.key] > 0 && <div key={t.key} style={{ flex: r[t.key], background: t.color }} />)}
                        </div>
                        <span style={{ color: C.dim, minWidth: "34px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{pct(r.prepaid, r.orders)}</span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > 10 && (
            <button onClick={() => setShowAll((v) => !v)} style={{ marginTop: "10px", padding: "6px 12px", borderRadius: "8px", border: `1px solid ${C.border}`, background: "#ffffff", color: C.dim, fontSize: "12px", cursor: "pointer" }}>
              {showAll ? "Show top 10" : `Show all ${rows.length} products`}
            </button>
          )}
        </>
      )}
    </div>
  );
}
