"use client";
import { useMemo, useState } from "react";
import { C, card, rangeDates, orderFacts, cancelledBeforeShipping, makeProductLookup, Thumb, pct, type Source, type ProductInfo } from "./shared";

// Analytics → Top RTO products (2026-10-01): products ranked by how many of
// their orders came back. Orders placed in the page's range (cancelled
// before shipping excluded, see ./shared's orderFacts), each followed to its outcome: RTO = passbook RTO charge (the
// single source of truth for RTO), delivered = shipment delivered, the rest
// cancelled at the courier or still on the way. RTO rate = RTO ÷ (delivered +
// RTO), i.e. only orders that have finished. An order counts once for every
// product in it.

type Mode = "count" | "rate";
const MIN_FINISHED_FOR_RATE = 10; // "highest rate" ignores products with too few finished orders to judge

interface Row extends ProductInfo { ordered: number; delivered: number; rto: number; cancelled: number; inProgress: number }

const rate = (r: { delivered: number; rto: number }) => (r.delivered + r.rto > 0 ? r.rto / (r.delivered + r.rto) : 0);

export default function RtoRanking({ store, range, src, products }: { store: string; range: { since: string; until: string } | null; src: Source | null; products: ProductInfo[] }) {
  const [mode, setMode] = useState<Mode>("count");
  const [showAll, setShowAll] = useState(false);

  const view = useMemo(() => {
    if (!src || !range) return null;
    const inRange = new Set(rangeDates(store, src.orders, range));
    const lookup = makeProductLookup(products);
    const byProduct = new Map<string, Row>();
    const total = { ordered: 0, delivered: 0, rto: 0, cancelled: 0, inProgress: 0 };
    const cancelledEarly = cancelledBeforeShipping(src).filter((d) => inRange.has(d)).length;
    let voidedShipped = 0;
    for (const f of orderFacts(src)) {
      if (!inRange.has(f.date)) continue;
      const bump = (r: { ordered: number; delivered: number; rto: number; cancelled: number; inProgress: number }) => {
        r.ordered++;
        if (f.outcome === "delivered") r.delivered++;
        else if (f.outcome === "rto") r.rto++;
        else if (f.outcome === "cancelled") r.cancelled++;
        else r.inProgress++;
      };
      bump(total);
      if (f.voided) voidedShipped++;
      const seen = new Set<string>();
      for (const li of f.lineItems) {
        const info = lookup(li);
        if (seen.has(info.key)) continue;
        seen.add(info.key);
        let r = byProduct.get(info.key);
        if (!r) { r = { ...info, ordered: 0, delivered: 0, rto: 0, cancelled: 0, inProgress: 0 }; byProduct.set(info.key, r); }
        bump(r);
      }
    }
    return { rows: [...byProduct.values()], total, cancelledEarly, voidedShipped };
  }, [src, range, store, products]);

  const ranked = useMemo(() => {
    if (!view) return [];
    if (mode === "count") return view.rows.filter((r) => r.rto > 0).sort((a, b) => b.rto - a.rto || rate(b) - rate(a));
    return view.rows.filter((r) => r.delivered + r.rto >= MIN_FINISHED_FOR_RATE).sort((a, b) => rate(b) - rate(a) || b.rto - a.rto);
  }, [view, mode]);

  if (!src) return null;
  const visible = showAll ? ranked : ranked.slice(0, 10);
  const maxRate = Math.max(0.0001, ...ranked.map(rate));
  const th = (label: string, right = true) => (
    <th key={label} style={{ textAlign: right ? "right" : "left", padding: "9px 12px", fontSize: "11px", fontWeight: 600, color: C.faint, borderBottom: `1px solid ${C.border}`, whiteSpace: "nowrap" }}>{label}</th>
  );
  const num = (n: number, strong = false) => (
    <td style={{ padding: "8px 12px", textAlign: "right", color: strong ? C.ink : C.dim, fontWeight: strong ? 700 : 400, fontVariantNumeric: "tabular-nums" }}>{n.toLocaleString("en-IN")}</td>
  );

  return (
    <div style={{ ...card, padding: "18px 20px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", flexWrap: "wrap", marginBottom: "14px" }}>
        <div>
          <div style={{ fontSize: "15px", fontWeight: 700, color: C.ink }}>Top RTO products</div>
          <div style={{ fontSize: "12px", color: C.faint, marginTop: "3px", maxWidth: "640px" }}>
            Orders placed in the period and what happened to them. RTO = passbook RTO charge. RTO rate = RTO ÷ (delivered + RTO), so orders still on the way don&apos;t count yet.
          </div>
        </div>
        <div role="group" aria-label="Rank by" style={{ display: "inline-flex", gap: "2px", padding: "3px", background: C.soft, border: `1px solid ${C.border}`, borderRadius: "10px" }}>
          {([["count", "Most RTOs"], ["rate", "Highest RTO rate"]] as const).map(([m, label]) => (
            <button key={m} onClick={() => setMode(m)} aria-pressed={mode === m}
              style={{ padding: "5px 10px", borderRadius: "7px", border: "none", cursor: "pointer", fontSize: "12px", fontWeight: mode === m ? 600 : 500, background: mode === m ? "#ffffff" : "transparent", color: mode === m ? "#4a54e1" : C.dim, boxShadow: mode === m ? "0 1px 2px rgba(16,26,51,0.08)" : "none" }}>
              {label}
            </button>
          ))}
        </div>
      </div>

      {!view ? (
        <div style={{ padding: "40px", textAlign: "center", color: C.faint, fontSize: "13px" }}>Loading…</div>
      ) : (
        <>
          <div style={{ display: "flex", gap: "18px", flexWrap: "wrap", fontSize: "12px", color: C.dim, marginBottom: "12px" }}>
            <span>All products: <b style={{ color: C.ink }}>{(view.total.ordered + view.cancelledEarly).toLocaleString("en-IN")}</b> placed</span>
            <span><b style={{ color: C.ink }}>{view.cancelledEarly.toLocaleString("en-IN")}</b> cancelled before shipping</span>
            <span title={view.voidedShipped > 0 ? `Includes ${view.voidedShipped} cancelled in Shopify but shipped anyway` : undefined}>
              <b style={{ color: C.ink }}>{view.total.ordered.toLocaleString("en-IN")}</b> ordered{view.voidedShipped > 0 ? ` (incl. ${view.voidedShipped} cancelled in Shopify but shipped)` : ""}
            </span>
            <span><b style={{ color: C.ink }}>{view.total.delivered.toLocaleString("en-IN")}</b> delivered</span>
            <span><b style={{ color: C.ink }}>{view.total.rto.toLocaleString("en-IN")}</b> RTO</span>
            <span><b style={{ color: C.ink }}>{view.total.inProgress.toLocaleString("en-IN")}</b> on the way</span>
            <span><b style={{ color: C.ink }}>{view.total.cancelled.toLocaleString("en-IN")}</b> cancelled at courier</span>
            <span>RTO rate <b style={{ color: C.ink }}>{pct(view.total.rto, view.total.delivered + view.total.rto)}</b></span>
          </div>

          {ranked.length === 0 ? (
            <div style={{ padding: "30px", textAlign: "center", color: C.faint, fontSize: "13px" }}>
              {mode === "count" ? "No RTOs for orders placed in this period." : `No product has ${MIN_FINISHED_FOR_RATE}+ finished orders in this period.`}
            </div>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "13px" }}>
                <thead>
                  <tr>{th("#", false)}{th("Product", false)}{th("Ordered")}{th("Delivered")}{th("RTO")}{th("On the way")}{th("Cancelled")}{th("RTO rate")}</tr>
                </thead>
                <tbody>
                  {visible.map((r, i) => (
                    <tr key={r.key} style={{ borderBottom: `1px solid ${C.border}` }}>
                      <td style={{ padding: "8px 12px", color: C.faint, fontWeight: 700, width: "28px" }}>{i + 1}</td>
                      <td style={{ padding: "8px 12px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: "220px" }}>
                          <Thumb url={r.imageUrl} />
                          <span style={{ color: C.ink, fontWeight: 500 }}>{r.title}</span>
                        </div>
                      </td>
                      {num(r.ordered)}
                      {num(r.delivered)}
                      {num(r.rto, true)}
                      {num(r.inProgress)}
                      {num(r.cancelled)}
                      <td style={{ padding: "8px 12px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", justifyContent: "flex-end" }}>
                          <div aria-hidden style={{ width: "80px", height: "8px", borderRadius: "4px", background: C.soft, overflow: "hidden" }}>
                            <div style={{ width: `${(rate(r) / maxRate) * 100}%`, height: "100%", background: "#dc2f4a", borderRadius: "4px" }} />
                          </div>
                          <span style={{ color: C.ink, fontWeight: 600, minWidth: "36px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{pct(r.rto, r.delivered + r.rto)}</span>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {ranked.length > 10 && (
            <button onClick={() => setShowAll((v) => !v)} style={{ marginTop: "10px", padding: "6px 12px", borderRadius: "8px", border: `1px solid ${C.border}`, background: "#ffffff", color: C.dim, fontSize: "12px", cursor: "pointer" }}>
              {showAll ? "Show top 10" : `Show all ${ranked.length} products`}
            </button>
          )}
        </>
      )}
    </div>
  );
}
