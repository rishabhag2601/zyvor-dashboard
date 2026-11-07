"use client";
import { useCallback, useEffect, useState } from "react";
import SocialLearning, { INTENT_LABEL } from "./SocialLearning";

// Customer Support → Instagram DMs: each conversation with its messages, the
// orders the agent matched, and the agent's draft (with its English) to
// approve, edit or dismiss. Data from /api/support/ig-dm (lib/igDm/).
const card = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" } as const;
const input = { background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "7px 10px", color: "#101a33", fontSize: "13px", outline: "none" } as const;
const btn = (bg: string, color = "#fff") => ({ padding: "6px 14px", borderRadius: "7px", border: "none", background: bg, color, fontSize: "12px", fontWeight: 700, cursor: "pointer" } as const);
const btnGhost = { padding: "6px 14px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "#fff", color: "#4a5670", fontSize: "12px", fontWeight: 700, cursor: "pointer" } as const;
const small = { ...btnGhost, padding: "2px 8px", fontSize: "11px" } as const;
const enBox = { fontSize: "13px", padding: "8px 10px", borderRadius: "8px", background: "#f6f7fb", border: "1px solid #e6e9f1", whiteSpace: "pre-wrap" } as const;

// "unsupported" = a message Instagram does not show apps (e.g. a shared ad).
function attachmentLabel(type: string): string {
  return type === "unsupported" ? "Shared a post or ad" : type;
}

interface Msg { id: string; fromMe: boolean; text: string; textEn: string; attachments: { type: string; url: string }[]; createdTime: string }
interface OrderInfo {
  orderName: string;
  verification: "strong" | "medium" | "weak";
  placedAt: string;
  items: { title: string; quantity: number }[];
  payment: string;
  cancelled: boolean;
  shipment: null | { status: string; awb: string; courier: string; expectedDelivery: string | null; deliveredAt: string | null; rtoDelivered: boolean };
}
interface Conv {
  id: string;
  username: string;
  status: "new" | "sending" | "replied" | "dismissed";
  lastMessageAt: string;
  lastInboundAt: string | null;
  draft: string;
  draftEn: string;
  draftCurrent: boolean;
  intent: string;
  language: string;
  answerable: boolean;
  reason: string;
  abusive: boolean;
  repliedBy: string;
  canReply: boolean;
  orders: OrderInfo[];
  messages: Msg[];
}

const STATUS_LABEL: Record<string, { text: string; color: string }> = {
  new: { text: "Waiting for reply", color: "#b45309" },
  sending: { text: "Sending…", color: "#b45309" },
  replied: { text: "Replied", color: "#0f9960" },
  dismissed: { text: "Dismissed", color: "#8a94aa" },
};

function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
const fmtDate = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" }) : "");

export default function IgInbox() {
  const [convs, setConvs] = useState<Conv[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [filter, setFilter] = useState("new");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [msgEn, setMsgEn] = useState<Record<string, string>>({});
  const [draftEn, setDraftEn] = useState<Record<string, { text: string; en: string }>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [learnKey, setLearnKey] = useState(0);

  const load = useCallback(async () => {
    const r = await fetch(`/api/support/ig-dm?status=${filter}`).then((res) => res.json()).catch((e) => ({ error: String(e) }));
    if (r.error) setError(r.error);
    else {
      setError(null);
      setConvs(r.conversations ?? []);
      setCounts(r.counts ?? {});
    }
  }, [filter]);

  useEffect(() => {
    setLoading(true);
    load().finally(() => setLoading(false));
  }, [load]);

  const sync = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const r = await fetch("/api/support/ig-dm/sync", { method: "POST" }).then((res) => res.json());
      setSyncMsg(
        r.ok
          ? `Synced: ${r.conversations} conversations, ${r.newMessages} new messages, ${r.drafted} drafted, ${r.autoSent} auto-sent, ${r.held} held.${r.catalogError ? ` Prices unavailable: ${r.catalogError}.` : ""}${r.learnError ? ` Learning failed: ${r.learnError}.` : ""}`
          : `Sync failed: ${r.error ?? "unknown error"}`
      );
      await load();
      setLearnKey((k) => k + 1);
    } finally {
      setSyncing(false);
    }
  };

  const post = async (path: string, body: Record<string, unknown> = {}) =>
    fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((res) => res.json());

  const send = async (c: Conv) => {
    const message = (editing[c.id] ?? c.draft).trim();
    if (!message) return;
    setBusy(c.id);
    try {
      const r = await post(`/api/support/ig-dm/${encodeURIComponent(c.id)}/reply`, { message });
      if (!r.ok) alert(`Send failed: ${r.error ?? "unknown error"}`);
      else {
        if (r.learnError) alert(`Sent, but it could not be saved for the agent to learn from: ${r.learnError}`);
        await load();
        setLearnKey((k) => k + 1);
      }
    } finally {
      setBusy(null);
    }
  };
  const dismiss = async (c: Conv) => {
    setBusy(c.id);
    try {
      await post(`/api/support/ig-dm/${encodeURIComponent(c.id)}/dismiss`);
      await load();
    } finally {
      setBusy(null);
    }
  };
  const translateMsg = async (c: Conv, m: Msg) => {
    if (msgEn[m.id] !== undefined) {
      setMsgEn((s) => { const n = { ...s }; delete n[m.id]; return n; });
      return;
    }
    if (m.textEn) return setMsgEn((s) => ({ ...s, [m.id]: m.textEn }));
    setBusy(`m:${m.id}`);
    try {
      const r = await post(`/api/support/ig-dm/${encodeURIComponent(c.id)}/translate`, { messageId: m.id });
      if (!r.ok) alert(`Translation failed: ${r.error ?? "unknown error"}`);
      else setMsgEn((s) => ({ ...s, [m.id]: r.english }));
    } finally {
      setBusy(null);
    }
  };
  const translateDraft = async (c: Conv, text: string) => {
    setBusy(`d:${c.id}`);
    try {
      const r = await post(`/api/support/ig-dm/${encodeURIComponent(c.id)}/translate`, { text });
      if (!r.ok) alert(`Translation failed: ${r.error ?? "unknown error"}`);
      else setDraftEn((s) => ({ ...s, [c.id]: { text, en: r.english } }));
    } finally {
      setBusy(null);
    }
  };
  // English beside the reply box; stale once the draft was edited.
  const englishOf = (c: Conv, draft: string): { en: string; stale: boolean } => {
    const mine = draftEn[c.id];
    if (mine && mine.text === draft) return { en: mine.en, stale: false };
    if (draft === c.draft) return { en: c.draftEn || (c.language && c.language !== "English" ? "" : draft), stale: !c.draftEn && !!c.language && c.language !== "English" };
    return { en: mine?.en || c.draftEn, stale: true };
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", fontSize: "12px", color: "#4a5670" }}>
          <span>Waiting: <b style={{ color: "#101a33" }}>{counts.new ?? 0}</b></span>
          <span>Replied: <b style={{ color: "#101a33" }}>{counts.replied ?? 0}</b></span>
          <span>Dismissed: <b style={{ color: "#101a33" }}>{counts.dismissed ?? 0}</b></span>
        </div>
        <div style={{ display: "flex", gap: "8px" }}>
          <select style={input} value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="new">Waiting for reply</option>
            <option value="replied">Replied</option>
            <option value="dismissed">Dismissed</option>
            <option value="all">All</option>
          </select>
          <button style={btn("#4a54e1")} disabled={syncing} onClick={sync}>{syncing ? "Syncing…" : "Sync now"}</button>
        </div>
      </div>
      {syncMsg && <div style={{ fontSize: "12.5px", color: "#4a5670" }}>{syncMsg}</div>}
      {error && <div style={{ ...card, padding: "12px 14px", color: "#dc2f4a", fontSize: "13px" }}>Could not load DMs: {error}</div>}

      <SocialLearning api="/api/support/ig-dm/learning" source="Approve & Send here, or typed in the Instagram app" reloadKey={learnKey} />

      {loading && <div style={{ fontSize: "13px", color: "#8a94aa" }}>Loading…</div>}
      {!loading && !error && convs.length === 0 && <div style={{ ...card, padding: "16px", fontSize: "13px", color: "#8a94aa" }}>No conversations here.</div>}

      {convs.map((c) => {
        const st = STATUS_LABEL[c.status] ?? STATUS_LABEL.new;
        const shown = expanded[c.id] ? c.messages : c.messages.slice(-6);
        const draft = editing[c.id] ?? c.draft;
        const { en, stale } = englishOf(c, draft);
        return (
          <div key={c.id} style={{ ...card, padding: "12px 14px", display: "flex", flexDirection: "column", gap: "8px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" }}>
              <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
                <a href={`https://instagram.com/${c.username}`} target="_blank" rel="noreferrer" style={{ fontWeight: 700, fontSize: "13.5px", color: "#101a33", textDecoration: "none" }}>@{c.username || "unknown"}</a>
                <span style={{ fontSize: "11px", color: st.color, fontWeight: 700 }}>{st.text}{c.status === "replied" && c.repliedBy ? ` (${c.repliedBy === "auto" ? "auto" : c.repliedBy === "meta" ? "in Instagram app" : "you"})` : ""}</span>
                {c.intent && <span style={{ fontSize: "11px", color: "#4a5670" }}>{INTENT_LABEL[c.intent] ?? c.intent}</span>}
                {c.language && c.language !== "English" && <span style={{ fontSize: "11px", color: "#8a94aa" }}>{c.language}</span>}
                {c.abusive && <span style={{ fontSize: "11px", color: "#dc2f4a", fontWeight: 700 }}>Abuse / spam: no reply</span>}
              </div>
              <span style={{ fontSize: "11px", color: "#8a94aa" }}>{timeAgo(c.lastMessageAt)}</span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
              {c.messages.length > shown.length && (
                <button style={{ ...small, alignSelf: "flex-start" }} onClick={() => setExpanded((s) => ({ ...s, [c.id]: true }))}>Show {c.messages.length - shown.length} earlier</button>
              )}
              {shown.map((m) => (
                <div key={m.id} style={{ alignSelf: m.fromMe ? "flex-end" : "flex-start", maxWidth: "85%" }}>
                  <div style={{ padding: "7px 10px", borderRadius: "12px", fontSize: "13px", whiteSpace: "pre-wrap", background: m.fromMe ? "#eef0fd" : "#f3f4f7", color: "#101a33" }}>
                    {m.text || <i style={{ color: "#8a94aa" }}>{m.attachments.map((a) => attachmentLabel(a.type)).join(", ") || "(no text)"}</i>}
                    {m.text && m.attachments.length > 0 && <span style={{ color: "#8a94aa", fontSize: "11px" }}> [{m.attachments.map((a) => attachmentLabel(a.type)).join(", ")}]</span>}
                    {m.attachments.some((a) => a.type === "unsupported") && (
                      <span style={{ display: "block", fontSize: "11px", color: "#b26b00" }}>Instagram hides shared ads and posts from apps. Open this chat in the Instagram app to see it.</span>
                    )}
                    {m.attachments.filter((a) => a.url).map((a, i) => (
                      <a key={i} href={a.url} target="_blank" rel="noreferrer" style={{ display: "block", fontSize: "11px", color: "#4a54e1" }}>Open {a.type}</a>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center", justifyContent: m.fromMe ? "flex-end" : "flex-start", marginTop: "2px" }}>
                    <span style={{ fontSize: "10.5px", color: "#8a94aa" }}>{timeAgo(m.createdTime)}</span>
                    {!m.fromMe && m.text && (
                      <button style={{ ...small, padding: "0 6px", fontSize: "10.5px" }} disabled={busy === `m:${m.id}`} onClick={() => translateMsg(c, m)}>
                        {busy === `m:${m.id}` ? "…" : msgEn[m.id] !== undefined ? "Hide English" : "Translate"}
                      </button>
                    )}
                  </div>
                  {msgEn[m.id] !== undefined && <div style={{ ...enBox, marginTop: "4px" }}>{msgEn[m.id]}</div>}
                </div>
              ))}
            </div>

            {c.orders.length > 0 && (
              <div style={{ fontSize: "12px", color: "#4a5670", padding: "8px 10px", borderRadius: "8px", border: "1px dashed #d6dbe6" }}>
                {c.orders.map((o) => (
                  <div key={o.orderName}>
                    <b style={{ color: "#101a33" }}>{o.orderName}</b> ({o.verification === "weak" ? "name match only, not shared" : `${o.verification} match`}) · {fmtDate(o.placedAt)} · {o.items.map((i) => `${i.quantity}× ${i.title}`).join(", ")} · {o.payment}
                    {o.cancelled ? " · cancelled" : ""}
                    {o.shipment ? ` · ${o.shipment.status}${o.shipment.courier ? `, ${o.shipment.courier}` : ""}${o.shipment.awb ? ` ${o.shipment.awb}` : ""}${o.shipment.expectedDelivery ? `, expected ${fmtDate(o.shipment.expectedDelivery)}` : ""}${o.shipment.deliveredAt ? `, delivered ${fmtDate(o.shipment.deliveredAt)}` : ""}` : " · not shipped yet"}
                  </div>
                ))}
              </div>
            )}

            {(c.status === "new" || c.status === "sending") && !c.abusive && (
              <>
                {!c.canReply && (
                  <div style={{ fontSize: "12px", color: "#b45309" }}>More than 24h since the customer&apos;s last message: Instagram only allows a reply from the Instagram app now.</div>
                )}
                {c.canReply && !c.draftCurrent && <div style={{ fontSize: "12px", color: "#8a94aa" }}>The agent drafts a reply on the next sync (every 5 min), or press Sync now. You can also write one yourself.</div>}
                {c.reason && c.draftCurrent && <div style={{ fontSize: "11.5px", color: c.answerable ? "#8a94aa" : "#b45309" }}>{c.answerable ? "" : "Needs you: "}{c.reason}</div>}
                {c.canReply && (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "8px" }}>
                    <textarea style={{ ...input, minHeight: "80px", width: "100%", resize: "vertical" }} value={draft} placeholder="Write a reply…" onChange={(e) => setEditing((s) => ({ ...s, [c.id]: e.target.value }))} />
                    <div style={{ ...enBox, color: stale ? "#8a94aa" : "#101a33", minHeight: "80px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", marginBottom: "2px" }}>
                        <span style={{ fontSize: "11px", fontWeight: 700, color: "#8a94aa" }}>Reply in English{stale && en ? " (before your edit)" : ""}</span>
                        {stale && draft.trim() && (
                          <button style={small} disabled={busy === `d:${c.id}`} onClick={() => translateDraft(c, draft)}>{busy === `d:${c.id}` ? "Translating…" : "Translate"}</button>
                        )}
                      </div>
                      {en || (draft.trim() ? "Not translated yet." : "")}
                    </div>
                  </div>
                )}
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                  {c.canReply && (
                    <button style={btn("#25D366", "#062b16")} disabled={busy === c.id || !draft.trim() || c.status === "sending"} onClick={() => send(c)}>
                      {busy === c.id ? "…" : "Approve & Send"}
                    </button>
                  )}
                  <button style={btnGhost} disabled={busy === c.id} onClick={() => dismiss(c)}>No reply needed</button>
                  <a href={`https://ig.me/m/${c.username}`} target="_blank" rel="noreferrer" style={{ ...btnGhost, textDecoration: "none" }}>Open in Instagram</a>
                </div>
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}
