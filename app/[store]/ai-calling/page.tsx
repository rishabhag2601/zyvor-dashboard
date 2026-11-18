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

const EXCLUDED_KEY = "ai-calling:excluded";

interface CallAllStatus {
  run: {
    id: string;
    status: "running" | "finished" | "stopped" | "failed";
    startedAt: string;
    endedAt: string | null;
    orderNames: string[];
    done: number;
    placed: number;
    skipped: { orderName: string; error: string }[];
    current: string | null;
    stopReason: string | null;
  };
  outcomes: Record<string, number>;
}

const OUTCOME_STYLE: Record<string, { label: string; color: string }> = {
  confirmed: { label: "Confirmed", color: "#0f9960" },
  confirmed_partial: { label: "Confirmed (2nd call needed)", color: "#0f9960" },
  cancelled: { label: "Cancelled", color: "#dc2f4a" },
  unclear: { label: "Unclear", color: "#b45309" },
  not_reachable: { label: "Not reachable", color: "#4a5670" },
  wrong_person: { label: "Wrong person", color: "#dc2f4a" },
};

function CallAllProgress({ status }: { status: CallAllStatus }) {
  const { run, outcomes } = status;
  const total = run.orderNames.length;
  const pct = total ? Math.round((run.done / total) * 100) : 0;
  const answered = Object.values(outcomes).reduce((a, b) => a + b, 0);
  const title =
    run.status === "running" ? `Calling ${Math.min(run.done + 1, total)} of ${total}${run.current ? ` — ${run.current}` : ""}`
    : run.status === "finished" ? `Call All finished — ${total} orders`
    : run.status === "stopped" ? `Call All stopped after ${run.done} of ${total}`
    : `Call All failed after ${run.done} of ${total}`;
  const barColor = run.status === "failed" ? "#dc2f4a" : run.status === "stopped" ? "#b45309" : "#4a54e1";
  return (
    <div style={{ border: `1px solid ${C.border}`, borderRadius: "10px", padding: "14px 16px", marginBottom: "12px", background: C.bg }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "12px", flexWrap: "wrap", marginBottom: "8px" }}>
        <span style={{ fontSize: "13px", fontWeight: 700, color: C.ink }}>{title}</span>
        <span style={{ fontSize: "12px", color: C.dim, fontVariantNumeric: "tabular-nums" }}>
          {pct}% · {run.placed} placed · {run.skipped.length} skipped · {answered} results back
        </span>
      </div>
      <div style={{ height: "8px", borderRadius: "4px", background: C.field, overflow: "hidden" }}>
        <div style={{ width: `${pct}%`, height: "100%", background: barColor, transition: "width 0.4s" }} />
      </div>
      {answered > 0 && (
        <div style={{ display: "flex", gap: "14px", flexWrap: "wrap", marginTop: "10px", fontSize: "12px" }}>
          {Object.entries(outcomes).sort((a, b) => b[1] - a[1]).map(([k, n]) => {
            const st = OUTCOME_STYLE[k] ?? { label: k, color: C.dim };
            return (
              <span key={k} style={{ color: C.dim }}>
                <span style={{ display: "inline-block", width: "8px", height: "8px", borderRadius: "50%", background: st.color, marginRight: "6px" }} />
                {st.label} <strong style={{ color: C.ink, fontVariantNumeric: "tabular-nums" }}>{n}</strong>
              </span>
            );
          })}
        </div>
      )}
      {run.stopReason && run.status !== "finished" && (
        <div style={{ fontSize: "12px", color: run.status === "failed" ? "#dc2f4a" : "#b45309", marginTop: "8px" }}>{run.stopReason}</div>
      )}
      {run.status === "running" && (
        <div style={{ fontSize: "11px", color: C.faint, marginTop: "8px" }}>Runs on the server — you can switch tabs or close this page.</div>
      )}
    </div>
  );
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

interface AutoCallInfo {
  settings: { cod: boolean; ndr: boolean };
  run: {
    slot: string;
    status: "running" | "finished" | "stopped" | "failed";
    startedAt: string;
    endedAt: string | null;
    targets: { queue: "cod" | "ndr"; orderName: string }[];
    done: number;
    placed: { cod: number; ndr: number };
    skipped: { queue: string; orderName: string; error: string }[];
    limitReached: { queue: string; orderName: string }[];
    current: string | null;
    stopReason: string | null;
  } | null;
  slots: number[];
  maxCalls: number;
  maxDays: number;
  maxCodAgeDays: number;
}

function slotLabel(hour: number): string {
  return hour === 12 ? "12 PM" : hour > 12 ? `${hour - 12} PM` : `${hour} AM`;
}

// Scheduled auto-calling (lib/voiceAgent/autoCalling.ts): one switch per
// queue, plus the latest run. The schedule itself lives in that file.
function AutoCallingPanel({ moduleEnabled }: { moduleEnabled: boolean | null }) {
  const [info, setInfo] = useState<AutoCallInfo | null>(null);
  const load = useCallback(async () => {
    const r = await fetch("/api/ai-calling/auto").then((x) => x.json()).catch(() => null);
    if (r?.settings) setInfo(r);
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);
  if (!info) return null;

  const toggle = async (queue: "cod" | "ndr") => {
    const next = !info.settings[queue];
    const what = queue === "cod" ? "COD confirmation" : "NDR re-delivery";
    if (next && !window.confirm(`Turn on scheduled ${what} calls? The AI agent will call these customers at ${info.slots.map(slotLabel).join(", ")} IST without anyone pressing Call All.`)) return;
    const r = await fetch("/api/ai-calling/auto", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [queue]: next }) }).then((x) => x.json());
    if (r?.settings) setInfo({ ...info, settings: r.settings });
  };

  const run = info.run;
  const Switch = ({ on, onClick }: { on: boolean; onClick: () => void }) => (
    <button onClick={onClick} style={{ width: "38px", height: "20px", borderRadius: "10px", border: "none", cursor: "pointer", background: on ? "#0f9960" : C.fieldBorder, position: "relative", transition: "background 0.15s", flexShrink: 0 }}>
      <span style={{ position: "absolute", top: "2px", left: on ? "20px" : "2px", width: "16px", height: "16px", borderRadius: "50%", background: "#fff", transition: "left 0.15s" }} />
    </button>
  );

  return (
    <div style={{ background: C.bg, border: `1px solid ${C.border}`, borderRadius: "10px", padding: "14px 16px", marginBottom: "16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <div style={{ fontSize: "13px", fontWeight: 700, color: C.ink }}>Scheduled calling</div>
          <div style={{ fontSize: "11px", color: C.faint, marginTop: "3px" }}>
            Calls at {info.slots.map(slotLabel).join(", ")} IST, once per slot. COD: max {info.maxCalls} scheduled calls per order over {info.maxDays} days, then the order is flagged for staff; only orders up to {info.maxCodAgeDays} days old; unticked orders below are skipped. NDR: no limit, called every slot until delivered, except agreed, refused, courier-refused and max-attempts orders. Manual calls don&apos;t count.
          </div>
        </div>
        <div style={{ display: "flex", gap: "18px", flexWrap: "wrap" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: C.dim }}>
            <Switch on={info.settings.cod} onClick={() => toggle("cod")} /> COD confirmation
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", color: C.dim }}>
            <Switch on={info.settings.ndr} onClick={() => toggle("ndr")} /> NDR re-delivery
          </label>
        </div>
      </div>
      {info.settings.cod && moduleEnabled === false && (
        <div style={{ fontSize: "11px", color: "#b45309", marginTop: "8px" }}>COD confirmation calls won&apos;t go out while the module is disabled.</div>
      )}
      {run && (
        <div style={{ fontSize: "11px", color: C.dim, marginTop: "10px", borderTop: `1px solid ${C.border}`, paddingTop: "8px" }}>
          {run.status === "running" ? "Running" : run.status === "finished" ? "Last run finished" : run.status === "stopped" ? "Last run stopped" : "Last run failed"}
          {" "}({run.slot.replace("@", " ")}:00 slot): {run.done} of {run.targets.length} done, {run.placed.cod} COD + {run.placed.ndr} NDR calls placed
          {run.skipped.length > 0 ? `, ${run.skipped.length} skipped` : ""}
          {run.limitReached.length > 0 ? `, ${run.limitReached.length} hit the call limit` : ""}
          {run.current ? ` · now ${run.current}` : ""}
          {run.stopReason ? ` · ${run.stopReason}` : ""}
        </div>
      )}
    </div>
  );
}

export default function AiCallingPage() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [orders, setOrders] = useState<AiCallableOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [callingId, setCallingId] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [bulk, setBulk] = useState<CallAllStatus | null>(null);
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

  // Call All runs on the server (lib/voiceAgent/aiCallAllRunner.ts), so it
  // keeps going in a background tab or after this page is closed. The page
  // only starts it, polls its progress and can stop it.
  const pollCallAll = useCallback(async (): Promise<CallAllStatus | null> => {
    const r = await fetch("/api/ai-calling/call-all").then((x) => x.json()).catch(() => null);
    if (!r?.run) { setBulk(null); return null; }
    const status: CallAllStatus = { run: r.run, outcomes: r.outcomes ?? {} };
    setBulk(status);
    return status;
  }, []);

  const running = bulk?.run.status === "running";
  useEffect(() => { pollCallAll(); }, [pollCallAll]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(pollCallAll, 3000);
    return () => clearInterval(t);
  }, [running, pollCallAll]);
  // Refresh the list once when a run ends, and keep polling a little longer
  // so results of the last calls show up in the outcome counts.
  const [lastRunEnded, setLastRunEnded] = useState<string | null>(null);
  useEffect(() => {
    const run = bulk?.run;
    if (!run || run.status === "running" || !run.endedAt || lastRunEnded === run.id) return;
    setLastRunEnded(run.id);
    load();
    const t = setInterval(pollCallAll, 5000);
    const stop = setTimeout(() => clearInterval(t), 5 * 60_000);
    return () => { clearInterval(t); clearTimeout(stop); };
  }, [bulk, lastRunEnded, load, pollCallAll]);

  const handleCallAll = async () => {
    const res = await fetch("/api/ai-calling/call-all", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ orderNames: selected.map((o) => o.orderName) }),
    }).then((x) => x.json());
    if (!res.ok) setMsg({ kind: "err", text: res.error ?? "Could not start Call All" });
    pollCallAll();
  };

  const handleStopCallAll = async () => {
    await fetch("/api/ai-calling/call-all", { method: "DELETE" });
    pollCallAll();
  };

  // The list and Call All both follow the Attempts filter.
  const columns = useMemo(() => orders.filter((o) => matchesAttempts(o.attempts, attemptsChoice)), [orders, attemptsChoice]);
  // Every order is ticked by default; unticking excludes it from Call All
  // (e.g. a customer staff already spoke to). Stored on the server since
  // 2026-10-17 so scheduled calls skip these orders too; a list left in this
  // browser's localStorage from before is moved over once.
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const saveExcluded = useCallback(async (next: Set<string>) => {
    setExcluded(next);
    const r = await fetch("/api/ai-calling/auto", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ excluded: [...next] }) }).then((x) => x.json()).catch(() => null);
    if (!r?.ok) setMsg({ kind: "err", text: "Could not save the excluded orders — scheduled calls may still call them" });
  }, []);
  useEffect(() => {
    (async () => {
      const r = await fetch("/api/ai-calling/auto").then((x) => x.json()).catch(() => null);
      if (!Array.isArray(r?.excluded)) return;
      let local: string[] = [];
      try { local = JSON.parse(localStorage.getItem(EXCLUDED_KEY) ?? "[]"); } catch {}
      const merged = new Set<string>([...r.excluded, ...local]);
      setExcluded(merged);
      if (local.length > 0) {
        await saveExcluded(merged);
        try { localStorage.removeItem(EXCLUDED_KEY); } catch {}
      }
    })();
  }, [saveExcluded]);
  const toggleExcluded = (orderName: string) => {
    const next = new Set(excluded);
    if (next.has(orderName)) next.delete(orderName); else next.add(orderName);
    saveExcluded(next);
  };
  const selected = useMemo(() => columns.filter((o) => !excluded.has(o.orderName)), [columns, excluded]);
  const allTicked = columns.length > 0 && selected.length === columns.length;
  const toggleAll = () => {
    const next = new Set(excluded);
    for (const o of columns) { if (allTicked) next.add(o.orderName); else next.delete(o.orderName); }
    saveExcluded(next);
  };

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1200px", margin: "0 auto" }}>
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

      <AutoCallingPanel moduleEnabled={enabled} />

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
        <div style={{ fontSize: "12px", color: C.dim }}>
          {columns.length} order{columns.length !== 1 ? "s" : ""} need calling{attemptsChoice.length > 0 ? ` (of ${orders.length})` : ""}{columns.length - selected.length > 0 ? ` · ${columns.length - selected.length} excluded` : ""}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        <AttemptsFilter counts={orders.map((o) => o.attempts)} value={attemptsChoice} onChange={setAttemptsChoice} disabled={running} />
        {running ? (
          <button
            onClick={handleStopCallAll}
            style={{ padding: "8px 16px", borderRadius: "8px", border: "1px solid #dc2f4a44", fontSize: "12px", fontWeight: 700, background: "rgba(220, 47, 74,0.12)", color: "#dc2f4a", cursor: "pointer" }}
          >
            Stop Call All
          </button>
        ) : (
          <button
            onClick={handleCallAll}
            disabled={!enabled || selected.length === 0}
            style={{
              padding: "8px 16px", borderRadius: "8px", border: "none", fontSize: "12px", fontWeight: 700,
              background: !enabled || selected.length === 0 ? C.fieldBorder : C.accent,
              color: !enabled || selected.length === 0 ? C.faint : "#fff",
              cursor: !enabled || selected.length === 0 ? "default" : "pointer",
            }}
          >
            {selected.length === columns.length ? `Call All (${columns.length})` : `Call Selected (${selected.length} of ${columns.length})`}
          </button>
        )}
        </div>
      </div>

      {bulk && <CallAllProgress status={bulk} />}

      <div style={{ border: `1px solid ${C.border}`, borderRadius: "10px", overflow: "hidden", overflowX: "auto" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12px", minWidth: "760px" }}>
          <thead>
            <tr style={{ background: C.field, borderBottom: `1px solid ${C.border}` }}>
              <th style={{ padding: "10px 0 10px 12px", width: "28px" }}>
                <input type="checkbox" checked={allTicked} onChange={toggleAll} disabled={running || columns.length === 0} title={allTicked ? "Exclude all" : "Include all"} style={{ cursor: "pointer", accentColor: C.accent }} />
              </th>
              {["Order", "Customer", "Phone", "Item", "COD Amount", "Attempts", "Last Outcome", "Last Called", ""].map((h) => (
                <th key={h} style={{ padding: "10px 12px", textAlign: "left", color: C.faint, fontWeight: 600, whiteSpace: "nowrap" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={10} style={{ padding: "28px", textAlign: "center", color: C.faint }}>Loading…</td></tr>
            ) : columns.length === 0 ? (
              <tr><td colSpan={10} style={{ padding: "28px", textAlign: "center", color: C.faint }}>Nothing needs calling right now.</td></tr>
            ) : columns.map((o) => {
              const label = formatAiCallLabel({ outcome: o.lastOutcome, attempts: o.attempts, outcomeAttempt: null });
              const cancelled = isAiCancelled(o.lastOutcome);
              return (
                <tr key={o.orderName} style={{ borderBottom: `1px solid ${C.border}`, cursor: "pointer", opacity: excluded.has(o.orderName) ? 0.5 : 1 }} onClick={() => setDrawerOrder(o.orderName)}>
                  <td style={{ padding: "10px 0 10px 12px" }} onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={!excluded.has(o.orderName)} onChange={() => toggleExcluded(o.orderName)} disabled={running} title="Include in Call All" style={{ cursor: "pointer", accentColor: C.accent }} />
                  </td>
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
