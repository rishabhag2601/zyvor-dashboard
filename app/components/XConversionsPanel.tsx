"use client";
import { Fragment, useEffect, useState } from "react";

// X (Twitter) Conversions API log for the Ads page (Zyvor). One row per
// Shopify order: what was (or would be, in dry run) sent to X and X's reply.
interface XRow {
  id: number; orderName: string; value: number; numberItems: number; identifiers: string;
  status: string; attempts: number; httpStatus: number | null; response: string; payload: string;
  createdAt: string; sentAt: string | null;
}
interface XData {
  config: { dryRun: boolean; sendOn: string; pixelId: string; configured: boolean };
  counts: Record<string, number>;
  rows: XRow[];
}

const STATUS_COLOR: Record<string, string> = {
  sent: "#0f9960", dry_run: "#4a54e1", waiting: "#b45309", sending: "#b45309",
  auth_pending: "#b45309", expired: "#8a94aa", failed: "#dc2f4a", skipped: "#8a94aa",
};

// Watched at a glance: once X approves Ads API access, auth_pending drops and
// sent goes up.
const HEADLINE = [
  { key: "auth_pending", label: "Auth pending" },
  { key: "sent", label: "Sent" },
  { key: "expired", label: "Expired" },
  { key: "failed", label: "Failed" },
];

export default function XConversionsPanel() {
  const [data, setData] = useState<XData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  useEffect(() => {
    fetch("/api/meta/x-conversions")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        setData(d);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  const cell = { padding: "8px 10px", fontSize: "12px", color: "#101a33", borderBottom: "1px solid #e6e9f1", textAlign: "left" as const };
  const head = { ...cell, color: "#8a94aa", fontWeight: 600 };

  return (
    <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden", marginTop: "16px" }}>
      <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1" }}>
        <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>X Conversions API</div>
        <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>
          {data
            ? `Purchases sent server-side to X pixel ${data.config.pixelId || "(not set)"} · ${data.config.dryRun ? "DRY RUN (nothing sent)" : "live"} · send on ${data.config.sendOn}${data.config.configured ? "" : " · X_ADS_* env missing"}`
            : "Purchases sent server-side to X"}
        </div>
      </div>
      {error && <div style={{ padding: "12px 18px", color: "#dc2f4a", fontSize: "12px" }}>Could not load: {error}</div>}
      {data && (
        <>
          <div style={{ padding: "14px 18px 4px", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: "10px" }}>
            {HEADLINE.map(({ key, label }) => (
              <div key={key} style={{ border: "1px solid #e6e9f1", borderRadius: "10px", padding: "10px 12px" }}>
                <div style={{ fontSize: "11px", color: "#8a94aa" }}>{label}</div>
                <div style={{ fontSize: "22px", fontWeight: 700, fontFamily: "var(--font-display)", color: (data.counts[key] ?? 0) > 0 ? STATUS_COLOR[key] : "#101a33" }}>
                  {data.counts[key] ?? 0}
                </div>
              </div>
            ))}
          </div>
          <div style={{ padding: "8px 18px 10px", display: "flex", gap: "14px", flexWrap: "wrap", fontSize: "12px", color: "#4a5670" }}>
            {Object.entries(data.counts).filter(([s]) => !HEADLINE.some((h) => h.key === s)).map(([s, n]) => (
              <span key={s}><span style={{ color: STATUS_COLOR[s] ?? "#4a5670", fontWeight: 600 }}>{s}</span> {n}</span>
            ))}
            {!Object.keys(data.counts).length && <span>No orders yet.</span>}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Time", "Order", "Value", "Items", "Identifiers", "Status", "X response"].map((h) => <th key={h} style={head}>{h}</th>)}
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <Fragment key={r.id}>
                    <tr onClick={() => setOpen(open === r.id ? null : r.id)} style={{ cursor: "pointer" }}>
                      <td style={cell}>{new Date(r.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                      <td style={cell}>{r.orderName}</td>
                      <td style={cell}>₹{r.value.toLocaleString("en-IN")}</td>
                      <td style={cell}>{r.numberItems}</td>
                      <td style={cell}>{r.identifiers || "none"}</td>
                      <td style={{ ...cell, color: STATUS_COLOR[r.status] ?? "#101a33", fontWeight: 600 }}>{r.status}{r.attempts > 1 ? ` (${r.attempts} tries)` : ""}</td>
                      <td style={{ ...cell, color: "#4a5670", maxWidth: "320px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {r.httpStatus ? `${r.httpStatus} ` : ""}{r.response}
                      </td>
                    </tr>
                    {open === r.id && (
                      <tr>
                        <td colSpan={7} style={{ ...cell, background: "#f7f8fc" }}>
                          <div style={{ fontSize: "11px", color: "#8a94aa", marginBottom: "4px" }}>Payload (hashed identifiers only)</div>
                          <pre style={{ margin: 0, fontSize: "11px", whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{JSON.stringify(JSON.parse(r.payload || "{}"), null, 2)}</pre>
                          {r.response && <div style={{ marginTop: "6px", fontSize: "11px", color: "#4a5670", wordBreak: "break-all" }}>Response: {r.response}</div>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
