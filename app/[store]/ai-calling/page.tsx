"use client";
import { useState, useEffect, useCallback, useMemo } from "react";
import { formatAiCallLabel, isAiCancelled } from "@/lib/voiceAgent/aiCallingShared";
import AttemptsFilter, { matchesAttempts, type AttemptsChoice } from "@/app/components/AttemptsFilter";

// Zyvor-only "AI Calling" module — see CLAUDE.md's AI Calling section for
// the full design. Reached only via the sidebar's admin+feature-flag-gated
// nav link (app/components/Sidebar.tsx), and server-gated independently by
// lib/zyvorAccess.ts's "ai-calling" module (RBAC) + this module's own
// enabled/disabled Setting flag (kill switch, separate from RBAC).

const C = {
  bg: "#ffffff", border: "#e6e9f1", ink: "#101a33", dim: "#4a5670",
  faint: "#8a94aa", field: "#f7f8fc", fieldBorder: "#d6dbe6", accent: "#4a54e1",
};

interface AiCallableOrder {
  orderName: string;
  customerName: string | null;
  phone: string | null;
  lineItems: { title: string; quantity: number }[];
  codAmount: number | null;
  attempts: number;
  lastOutcome: string | null;
  lastCalledAt: string | null;
}

function itemsLabel(items: { title: string; quantity: number }[]): string {
  if (!items.length) return "—";
  return items.map((li) => `${li.title} ×${li.quantity}`).join(", ");
}

function fmtWhen(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
}

function inr(n: number | null): string {
  return n == null ? "—" : `₹${n.toLocaleString("en-IN")}`;
}

export default function AiCallingPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [orders, setOrders] = useState<AiCallableOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [callingId, setCallingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [bulk, setBulk] = useState<{ running: boolean; done: number; total: number; skipped: number } | null>(null);
  const [drawerOrder, setDrawerOrder] = useState<string | null>(null);
  const [attemptsChoice, setAttemptsChoice] = useState<AttemptsChoice>([]);

  const load = useCallback(async () => {
    setLoading(true);
    const [settingsRes, ordersRes] = await Promise.all([
      fetch("/api/ai-calling/settings").then((r) => r.json()),
      fetch("/api/ai-calling/orders").then((r) => r.json()),
    ]);
    setEnabled(!!settingsRes.enabled);
    setOrders(ordersRes.orders ?? []);
    setLoading(false);
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(null), 6000);
    return () => clearTimeout(t);
  }, [msg]);

  const toggleEnabled = async () => {
    const next = !enabled;
    setEnabled(next);
    await fetch("/api/ai-calling/settings", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled: next }) });
  };

  const callOne = async (orderName: string): Promise<{ ok: boolean; error?: string; reason?: string }> => {
    const res = await fetch(`/api/ai-calling/orders/${encodeURIComponent(orderName)}/call`, { method: "POST" });
    return res.json();
  };

  const handleSingleCall = async (orderName: string) => {
    setCallingId(orderName);
    const result = await callOne(orderName);
    setCallingId(null);
    if (result.ok) {
      setMsg({ kind: "ok", text: `Call placed for ${orderName}` });
      load();
    } else {
      setMsg({ kind: "err", text: `${orderName}: ${result.error ?? result.reason ?? "failed"}` });
    }
  };

  // Sequential, one at a time — not Promise.all. Skips (doesn't error the
  // whole run on) orders that fail eligibility mid-run, e.g. the 2/day cap
  // being hit by an order that was also called manually during this run.
  // No cost-confirmation prompt, per spec. Calls don't wait for each other
  // to finish, so several ring at once — the Plivo voice agent caps how many
  // run together and answers "agent_busy" beyond that (nothing dialled);
  // this loop then waits and retries the same order instead of skipping it.
  const handleCallAll = async () => {
    const targets = [...columns];
    setBulk({ running: true, done: 0, total: targets.length, skipped: 0 });
    let skipped = 0;
    for (let i = 0; i < targets.length; i++) {
      let result = await callOne(targets[i].orderName);
      for (let tries = 0; !result.ok && result.reason === "agent_busy" && tries < 60; tries++) {
        await new Promise((res) => setTimeout(res, 10_000));
        result = await callOne(targets[i].orderName);
      }
      if (!result.ok && (result.reason === "agent_unavailable" || result.reason === "db_unavailable")) {
        // OpenAI unusable (credits / key), or the database can't record
        // calls: stop instead of working through the list.
        setBulk({ running: false, done: i, total: targets.length, skipped });
        setMsg({ kind: "err", text: `Call All stopped after ${i} call(s): ${result.error}` });
        load();
        return;
      }
      if (!result.ok) skipped++;
      setBulk({ running: true, done: i + 1, total: targets.length, skipped });
    }
    setBulk({ running: false, done: targets.length, total: targets.length, skipped });
    setMsg({ kind: "ok", text: `Call All finished — ${targets.length - skipped} placed, ${skipped} skipped (already resolved, or a call error)` });
    load();
  };

  // The list and Call All both follow the Attempts filter.
  const columns = useMemo(() => orders.filter((o) => matchesAttempts(o.attempts, attemptsChoice)), [orders, attemptsChoice]);

  return (
    <div style={{ padding: "28px", maxWidth: "1200px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px", marginBottom: "8px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: C.ink, margin: 0 }}>AI Calling</h1>
          <p style={{ fontSize: "12px", color: C.faint, marginTop: "4px" }}>
            AI voice-confirmation calls for unconfirmed COD orders — unlimited dials, leaves the queue only on a customer confirm/cancel or a manual override.
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <span style={{ fontSize: "11px", color: C.dim }}>Module {enabled ? "enabled" : "disabled"}</span>
          <button
            onClick={toggleEnabled}
            disabled={enabled === null}
            style={{
              width: "38px", height: "20px", borderRadius: "10px", border: "none", cursor: "pointer",
              background: enabled ? "#0f9960" : C.fieldBorder, position: "relative", transition: "background 0.15s",
            }}
          >
            <span style={{ position: "absolute", top: "2px", left: enabled ? "20px" : "2px", width: "16px", height: "16px", borderRadius: "50%", background: "#fff", transition: "left 0.15s" }} />
          </button>
        </div>
      </div>

      {msg && (
        <div style={{ padding: "8px 12px", borderRadius: "8px", fontSize: "12px", marginBottom: "12px", background: msg.kind === "ok" ? "rgba(15, 153, 96,0.12)" : "rgba(220, 47, 74,0.12)", color: msg.kind === "ok" ? "#0f9960" : "#dc2f4a" }}>
          {msg.text}
        </div>
      )}

      {enabled === false && (
        <div style={{ padding: "12px 14px", borderRadius: "8px", background: "rgba(245,158,11,0.12)", color: "#b45309", fontSize: "12px", marginBottom: "16px" }}>
          Module is disabled — the list below still shows callable orders, but Call/Call All are blocked until you enable it above.
        </div>
      )}

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
        <div style={{ fontSize: "12px", color: C.dim }}>
          {columns.length} order{columns.length !== 1 ? "s" : ""} need calling{attemptsChoice.length > 0 ? ` (of ${orders.length})` : ""}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        <AttemptsFilter counts={orders.map((o) => o.attempts)} value={attemptsChoice} onChange={setAttemptsChoice} disabled={bulk?.running} />
        <button
          onClick={handleCallAll}
          disabled={!enabled || bulk?.running || columns.length === 0}
          style={{
            padding: "8px 16px", borderRadius: "8px", border: "none", fontSize: "12px", fontWeight: 700,
            background: !enabled || columns.length === 0 ? C.fieldBorder : C.accent,
            color: !enabled || columns.length === 0 ? C.faint : "#fff",
            cursor: !enabled || bulk?.running || columns.length === 0 ? "default" : "pointer",
          }}
        >
          {bulk?.running ? `Calling ${bulk.done} of ${bulk.total}…` : `Call All (${columns.length})`}
        </button>
        </div>
      </div>

      <div style={{ border: `1px solid ${C.border}`, borderRadius: "10px", overflow: "hidden", overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px", minWidth: "760px" }}>
          <thead>
            <tr style={{ background: C.field, borderBottom: `1px solid ${C.border}` }}>
              {["Order", "Customer", "Phone", "Item", "COD Amount", "Attempts", "Last Outcome", "Last Called", ""].map((h) => (
                <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={9} style={{ padding: "28px", textAlign: "center", color: C.faint }}>Loading…</td></tr>
            ) : columns.length === 0 ? (
              <tr><td colSpan={9} style={{ padding: "28px", textAlign: "center", color: C.faint }}>Nothing needs calling right now.</td></tr>
            ) : columns.map((o) => {
              const label = formatAiCallLabel({ outcome: o.lastOutcome, attempts: o.attempts, outcomeAttempt: null });
              const cancelled = isAiCancelled(o.lastOutcome);
              return (
                <tr key={o.orderName} style={{ borderBottom: `1px solid ${C.border}`, cursor: "pointer" }} onClick={() => setDrawerOrder(o.orderName)}>
                  <td style={{ padding: "10px 12px", fontWeight: 600, color: C.ink }}>{o.orderName}</td>
                  <td style={{ padding: "10px 12px", color: C.dim }}>{o.customerName ?? "—"}</td>
                  <td style={{ padding: "10px 12px", color: C.dim, fontFamily: "monospace", fontSize: "11px" }}>{o.phone ?? "—"}</td>
                  <td style={{ padding: "10px 12px", color: C.dim, maxWidth: "220px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={itemsLabel(o.lineItems)}>{itemsLabel(o.lineItems)}</td>
                  <td style={{ padding: "10px 12px", color: C.dim }}>{inr(o.codAmount)}</td>
                  <td style={{ padding: "10px 12px", color: C.dim }}>{o.attempts}</td>
                  <td style={{ padding: "10px 12px" }}>
                    {label ? (
                      <span style={{ fontSize: "10px", fontWeight: 600, padding: "2px 8px", borderRadius: "10px", background: cancelled ? "rgba(220, 47, 74,0.15)" : "rgba(148,160,184,0.15)", color: cancelled ? "#dc2f4a" : C.dim }}>{label}</span>
                    ) : <span style={{ color: C.faint }}>—</span>}
                  </td>
                  <td style={{ padding: "10px 12px", color: C.dim, whiteSpace: "nowrap" }}>{fmtWhen(o.lastCalledAt)}</td>
                  <td style={{ padding: "10px 12px" }} onClick={(e) => e.stopPropagation()}>
                    <button
                      onClick={() => handleSingleCall(o.orderName)}
                      disabled={!enabled || callingId === o.orderName}
                      style={{
                        padding: "5px 12px", borderRadius: "6px", border: `1px solid ${C.accent}44`, fontSize: "11px", fontWeight: 600,
                        background: enabled ? "rgba(74, 84, 225,0.12)" : C.field, color: enabled ? C.accent : C.faint,
                        cursor: !enabled || callingId === o.orderName ? "default" : "pointer", whiteSpace: "nowrap",
                      }}
                    >
                      {callingId === o.orderName ? "Calling…" : "Call"}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {drawerOrder && <OrderDetailDrawer orderName={drawerOrder} onClose={() => setDrawerOrder(null)} onChanged={load} />}
    </div>
  );
}

interface HistoryEntry {
  id: number;
  outcome: string | null;
  callNumber: number | null;
  summary: string | null;
  transcript: string | null;
  interactionId: string | null;
  createdAt: string;
  errorNote: string | null;
}

function OrderDetailDrawer({ orderName, onClose, onChanged }: { orderName: string; onClose: () => void; onChanged: () => void }) {
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [aiCallOrder, setAiCallOrder] = useState<{ attempts: number; outcome: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [expandedId, setExpandedId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await fetch(`/api/ai-calling/orders/${encodeURIComponent(orderName)}/history`).then((x) => x.json());
    setHistory(r.history ?? []);
    setAiCallOrder(r.aiCallOrder ?? null);
    setLoading(false);
  }, [orderName]);
  useEffect(() => { load(); }, [load]);

  const override = async (outcome: "confirmed" | "cancelled") => {
    setSaving(true);
    await fetch(`/api/ai-calling/orders/${encodeURIComponent(orderName)}/override`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ outcome }),
    });
    setSaving(false);
    await load();
    onChanged();
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(15,23,42,0.4)", zIndex: 100, display: "flex", justifyContent: "flex-end" }} onClick={onClose}>
      <div
        style={{ width: "min(480px, 100vw)", height: "100%", background: "#fff", boxShadow: "-8px 0 24px rgba(16,24,40,0.15)", overflowY: "auto", padding: "20px" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 700, color: C.ink, margin: 0 }}>{orderName}</h2>
          <button onClick={onClose} style={{ border: "none", background: "none", fontSize: "18px", color: C.faint, cursor: "pointer" }}>×</button>
        </div>

        <div style={{ display: "flex", gap: "8px", marginBottom: "16px" }}>
          <button
            onClick={() => override("confirmed")}
            disabled={saving}
            style={{ flex: 1, padding: "8px", borderRadius: "8px", border: "1px solid #05966944", background: "rgba(15, 153, 96,0.12)", color: "#0f9960", fontSize: "12px", fontWeight: 700, cursor: saving ? "wait" : "pointer" }}
          >
            Manually Confirm
          </button>
          <button
            onClick={() => override("cancelled")}
            disabled={saving}
            style={{ flex: 1, padding: "8px", borderRadius: "8px", border: "1px solid #dc262644", background: "rgba(220, 47, 74,0.12)", color: "#dc2f4a", fontSize: "12px", fontWeight: 700, cursor: saving ? "wait" : "pointer" }}
          >
            Manually Cancel
          </button>
        </div>

        {aiCallOrder && (
          <div style={{ fontSize: "11px", color: C.dim, marginBottom: "16px", padding: "8px 10px", background: C.field, borderRadius: "8px" }}>
            Attempts: {aiCallOrder.attempts} · Current outcome: {aiCallOrder.outcome ?? "in progress"}
          </div>
        )}

        <h3 style={{ fontSize: "12px", fontWeight: 700, color: C.dim, textTransform: "uppercase", letterSpacing: "0.03em", marginBottom: "8px" }}>Call History</h3>
        {loading ? (
          <div style={{ color: C.faint, fontSize: "12px" }}>Loading…</div>
        ) : history.length === 0 ? (
          <div style={{ color: C.faint, fontSize: "12px" }}>No calls logged yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {history.map((h) => (
              <div key={h.id} style={{ border: `1px solid ${C.border}`, borderRadius: "8px", padding: "10px 12px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: C.dim, marginBottom: "4px" }}>
                  <span style={{ fontWeight: 600, color: C.ink }}>{h.outcome ?? "—"}{h.callNumber != null ? ` (call ${h.callNumber})` : ""}</span>
                  <span>{fmtWhen(h.createdAt)}</span>
                </div>
                {h.summary && <div style={{ fontSize: "11px", color: C.dim, marginBottom: "4px" }}>{h.summary}</div>}
                {h.errorNote && <div style={{ fontSize: "11px", color: "#b45309", marginBottom: "4px" }}>{h.errorNote}</div>}
                {h.transcript && (
                  <button
                    onClick={() => setExpandedId(expandedId === h.id ? null : h.id)}
                    style={{ fontSize: "10px", color: C.accent, background: "none", border: "none", cursor: "pointer", padding: 0 }}
                  >
                    {expandedId === h.id ? "Hide transcript" : "Show transcript"}
                  </button>
                )}
                {expandedId === h.id && h.transcript && (
                  <pre style={{ fontSize: "10px", color: C.dim, whiteSpace: "pre-wrap", marginTop: "6px", background: C.field, padding: "8px", borderRadius: "6px" }}>{h.transcript}</pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
