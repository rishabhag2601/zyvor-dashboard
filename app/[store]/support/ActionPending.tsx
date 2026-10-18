"use client";
import { useCallback, useEffect, useState } from "react";
import { BotIcon, RefreshIcon } from "@/app/components/Icons";

// Customer Support → Action Pending (2026-10-18). Every return, exchange,
// refund or replacement the support agents (or staff) accepted and told the
// customer about, for staff to carry out by hand: arrange the pickup, refund,
// or ship the replacement, then mark it done.

const card = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" } as const;
const input = { background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "7px 10px", color: "#101a33", fontSize: "13px", outline: "none" } as const;
const btn = (bg: string, color = "#fff") => ({ padding: "7px 14px", borderRadius: "7px", border: "none", background: bg, color, fontSize: "12.5px", fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "6px" } as const);
const btnGhost = { padding: "7px 14px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "#fff", color: "#4a5670", fontSize: "12.5px", fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "6px" } as const;
const muted = { color: "#8a94aa", fontSize: "12px" } as const;

type Status = "open" | "done" | "dismissed" | "all";
const STATUSES: { key: Status; label: string }[] = [
  { key: "open", label: "To do" },
  { key: "done", label: "Done" },
  { key: "dismissed", label: "Dismissed" },
  { key: "all", label: "All" },
];

const ACTION_STYLE: Record<string, { label: string; color: string; bg: string; todo: string }> = {
  return: { label: "Return", color: "#b45309", bg: "rgba(245,158,11,0.12)", todo: "Arrange the return pickup, inspect the item, then refund minus the fee." },
  exchange: { label: "Exchange", color: "#4a54e1", bg: "rgba(74,84,225,0.1)", todo: "Arrange the pickup, inspect the item, then ship the exchange." },
  refund: { label: "Refund", color: "#dc2f4a", bg: "rgba(220,47,74,0.1)", todo: "Refund after the item is received and inspected." },
  replacement: { label: "Replacement", color: "#0f9960", bg: "rgba(15,153,96,0.1)", todo: "Arrange the pickup of the faulty item and ship a replacement after inspection." },
};

interface Action {
  id: number; orderName: string; customerEmail: string; customerName: string; subject: string; intent: string; actionType: string;
  fee: number | null; policyClause: string; summary: string; confidence: number;
  vision: null | { summary: string; condition: string; damageKind: string; confidence: number };
  reply: string; sentAt: string | null; sentBy: string; status: string; note: string; resolvedBy: string; resolvedAt: string | null; createdAt: string;
}

const fullDate = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

export default function ActionPending({ onCount }: { onCount?: (n: number) => void }) {
  const [status, setStatus] = useState<Status>("open");
  const [data, setData] = useState<{ counts: Record<string, number>; actions: Action[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/support/actions?status=${status}`, { cache: "no-store" });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setData(d);
      setError(null);
      onCount?.(d.counts.open ?? 0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [status, onCount]);

  useEffect(() => { load(); }, [load]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
          {STATUSES.map((s) => (
            <button
              key={s.key}
              onClick={() => setStatus(s.key)}
              style={{ ...btnGhost, padding: "5px 12px", ...(status === s.key ? { background: "#101a33", color: "#fff", borderColor: "#101a33" } : {}) }}
            >
              {s.label}
              {s.key !== "all" && data?.counts[s.key] ? ` (${data.counts[s.key]})` : ""}
            </button>
          ))}
        </div>
        <button style={btnGhost} onClick={load}><RefreshIcon />Refresh</button>
      </div>
      <div style={{ ...muted, fontSize: "12.5px" }}>
        Returns, exchanges, refunds and replacements our support agents accepted and already told the customer about. Carry each one out by hand, then mark it done.
      </div>
      {error && <div style={{ fontSize: "12.5px", color: "#dc2f4a" }}>Could not load: {error}</div>}
      {data && data.actions.length === 0 && (
        <div style={{ ...card, padding: "28px", textAlign: "center", color: "#8a94aa", fontSize: "13px" }}>
          {status === "open" ? "Nothing to do. Accepted requests show up here once the reply has gone out." : "Nothing here."}
        </div>
      )}
      {data?.actions.map((a) => <ActionCard key={a.id} a={a} onChanged={load} />)}
    </div>
  );
}

function ActionCard({ a, onChanged }: { a: Action; onChanged: () => void }) {
  const [note, setNote] = useState(a.note);
  const [busy, setBusy] = useState(false);
  const [showReply, setShowReply] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const style = ACTION_STYLE[a.actionType] ?? { label: a.actionType || "Action", color: "#4a5670", bg: "rgba(148,160,184,0.15)", todo: "" };

  async function set(next: "done" | "dismissed" | "open") {
    setBusy(true);
    setMsg(null);
    try {
      const r = await fetch(`/api/support/actions/${a.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: next, note }) });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      onChanged();
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ ...card, padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px", borderLeft: `3px solid ${style.color}` }}>
      <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
        <span style={{ fontSize: "11px", fontWeight: 700, padding: "3px 9px", borderRadius: "20px", color: style.color, background: style.bg }}>{style.label}</span>
        <b style={{ fontSize: "15px", color: "#101a33" }}>{a.orderName || "No order"}</b>
        <span style={{ fontSize: "13px", color: "#4a5670" }}>{a.customerName ? `${a.customerName} · ` : ""}{a.customerEmail}</span>
        {a.fee != null && <span style={{ fontSize: "12px", fontWeight: 700, color: "#b45309" }}>Customer pays ₹{a.fee}</span>}
        <span style={{ ...muted, marginLeft: "auto" }}>Accepted {fullDate(a.createdAt)}</span>
      </div>

      <div style={{ fontSize: "13px", color: "#101a33" }}>
        <BotIcon size={13} /> {a.summary}
      </div>
      {style.todo && a.status === "open" && <div style={{ fontSize: "12.5px", color: "#4a5670" }}><b>To do:</b> {style.todo}</div>}
      <div style={{ display: "grid", gap: "4px", fontSize: "12px", color: "#4a5670", background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", padding: "8px 10px" }}>
        {a.policyClause && <div><b>Policy:</b> {a.policyClause}</div>}
        {a.vision && <div><b>Photo check:</b> {a.vision.summary} ({a.vision.condition}, {a.vision.damageKind}, {Math.round(a.vision.confidence * 100)}% sure)</div>}
        <div><b>Mail:</b> {a.subject || "(no subject)"} · reply {a.sentAt ? `sent ${fullDate(a.sentAt)} by ${a.sentBy === "auto" ? "the agents" : a.sentBy.replace(/^user:/, "")}` : "not sent"}</div>
        {a.status !== "open" && a.resolvedAt && <div><b>{a.status === "done" ? "Done" : "Dismissed"}:</b> {fullDate(a.resolvedAt)} by {a.resolvedBy.replace(/^user:/, "")}</div>}
      </div>

      <div>
        <button style={{ ...btnGhost, padding: "4px 10px", fontSize: "12px" }} onClick={() => setShowReply((v) => !v)}>{showReply ? "Hide" : "Show"} the reply we sent</button>
        {showReply && <pre style={{ marginTop: "8px", whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: "13px", color: "#101a33", background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", padding: "10px" }}>{a.reply}</pre>}
      </div>

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
        <input style={{ ...input, flex: "1 1 240px" }} placeholder="Note, e.g. pickup AWB, refund ID" value={note} onChange={(e) => setNote(e.target.value)} />
        {a.status === "open" ? (
          <>
            <button style={btn("#0f9960")} disabled={busy} onClick={() => set("done")}>Mark done</button>
            <button style={btnGhost} disabled={busy} onClick={() => set("dismissed")}>Dismiss</button>
          </>
        ) : (
          <button style={btnGhost} disabled={busy} onClick={() => set("open")}>Reopen</button>
        )}
      </div>
      {msg && <div style={{ fontSize: "12.5px", color: "#dc2f4a" }}>{msg}</div>}
    </div>
  );
}
