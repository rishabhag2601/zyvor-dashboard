"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import MailBody from "./MailBody";
import { BotIcon, MailIcon, PaperclipIcon, RefreshIcon, SendIcon } from "@/app/components/Icons";

// Customer Support → Email. Left: conversations (one per customer address).
// Right: every mail with that customer, full headers and body, and the
// reply draft. Nothing is sent until someone presses Approve & Send.

const card = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" } as const;
const input = { background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "7px 10px", color: "#101a33", fontSize: "13px", outline: "none" } as const;
const btn = (bg: string, color = "#fff") => ({ padding: "7px 14px", borderRadius: "7px", border: "none", background: bg, color, fontSize: "12.5px", fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center" } as const);
const btnGhost = { padding: "7px 14px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "#fff", color: "#4a5670", fontSize: "12.5px", fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center" } as const;
const muted = { color: "#8a94aa", fontSize: "12px" } as const;

type View = "open" | "replied" | "dismissed" | "junk" | "all";
const VIEWS: { key: View; label: string }[] = [
  { key: "open", label: "Needs reply" },
  { key: "replied", label: "Replied" },
  { key: "dismissed", label: "Dismissed" },
  { key: "junk", label: "Spam & promos" },
  { key: "all", label: "All" },
];

const CATEGORY_STYLE: Record<string, { label: string; color: string; bg: string }> = {
  CUSTOMER: { label: "Customer", color: "#0f9960", bg: "rgba(15,153,96,0.1)" },
  SPAM: { label: "Spam", color: "#b45309", bg: "rgba(245,158,11,0.12)" },
  MARKETING: { label: "Promo", color: "#b45309", bg: "rgba(245,158,11,0.12)" },
  AUTOMATED: { label: "Automated", color: "#4a5670", bg: "rgba(148,160,184,0.15)" },
  OTHER: { label: "Other", color: "#4a5670", bg: "rgba(148,160,184,0.15)" },
  "": { label: "Not sorted yet", color: "#8a94aa", bg: "rgba(148,160,184,0.12)" },
};

interface Addr { address: string; name: string }
interface Attachment { index: number; filename: string; contentType: string; size: number; contentId: string; inline: boolean }
interface Conversation {
  address: string; name: string; latestId: number; subject: string; snippet: string; date: string;
  category: string; count: number; openCount: number; status: string; draft: string; orders: string[]; attachments: number;
}
interface ListResp {
  configured: boolean; message?: string; mailbox?: string;
  lastSync: null | { at: string; trigger: string; ok: boolean; error?: string; draftErrors?: string[] };
  counts: Partial<Record<View | "drafts", number>>;
  conversations: Conversation[];
}
interface Mail {
  id: number; direction: "in" | "out"; mailbox: string; messageId: string; inReplyTo: string;
  from: Addr; to: Addr[]; cc: Addr[]; bcc: Addr[]; replyTo: Addr[]; deliveredTo: string;
  subject: string; date: string; text: string; html: string; headers: { key: string; value: string }[];
  attachments: Attachment[]; size: number; category: string; categoryReason: string; status: string; repliedAt: string | null; orders: string[];
}
interface OrderFact {
  orderName: string; matchedBy: string; senderEmailMatches: boolean; placedAt: string; customerName: string; items: string[];
  totalPrice: number; payment: string; cancelledInShopify: boolean;
  shipment: null | { status: string; awb: string; courier: string; codAmount: number | null; expectedDelivery: string | null };
}
// What the support agents decided (lib/supportAgents/pipeline.ts).
interface AgentsReport {
  intent: string; decision: string; actionType: string; fee: number | null; policyClause: string; confidence: number; summary: string;
  verify: { ok: boolean; problems: string[] };
  holdReasons?: string[];
  vision: null | { ran: boolean; customerImages: number; condition?: string; damageKind?: string; matchesOrderedProduct?: string; originalPackaging?: string; confidence?: number; summary?: string; skipped: string[]; error?: string };
}
const DECISION_STYLE: Record<string, { label: string; color: string }> = {
  info: { label: "Answered", color: "#4a5670" },
  need_info: { label: "Asked for details", color: "#b45309" },
  accepted: { label: "Accepted", color: "#0f9960" },
  denied: { label: "Denied", color: "#dc2f4a" },
  hold: { label: "Needs a person", color: "#b45309" },
};

interface Draft {
  id: number; emailId: number; toAddress: string; cc: string[]; subject: string; body: string; status: string; model: string;
  context: { orders?: OrderFact[]; instruction?: string; agents?: AgentsReport }; error: string; createdBy: string; approvedBy: string; sentAt: string | null; createdAt: string;
}
interface ConvResp { address: string; mails: Mail[]; drafts: Draft[] }

function when(iso: string): string {
  const d = new Date(iso);
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days < 1) return d.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
  if (days < 7) return d.toLocaleDateString("en-IN", { weekday: "short", hour: "2-digit", minute: "2-digit" });
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
const fullDate = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
const fmtAddr = (a: Addr) => (a.name ? `${a.name} <${a.address}>` : a.address);
const fmtSize = (n: number) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

function Badge({ category }: { category: string }) {
  const s = CATEGORY_STYLE[category] ?? CATEGORY_STYLE.OTHER;
  return <span style={{ fontSize: "11px", fontWeight: 700, padding: "2px 8px", borderRadius: "20px", color: s.color, background: s.bg, whiteSpace: "nowrap" }}>{s.label}</span>;
}

export default function EmailInbox() {
  const [view, setView] = useState<View>("open");
  const [q, setQ] = useState("");
  const [list, setList] = useState<ListResp | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadList = useCallback(async () => {
    try {
      const r = await fetch(`/api/support/email?view=${view}&q=${encodeURIComponent(q)}`);
      const d = await r.json();
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      setList(d);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "failed to load");
    }
  }, [view, q]);

  useEffect(() => {
    const t = setTimeout(loadList, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [loadList, q]);

  const runSync = async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const r = await fetch("/api/support/email/sync", { method: "POST" });
      const d = await r.json();
      if (d.ok) {
        const got = Object.values(d.fetched as Record<string, number>).reduce((a, b) => a + b, 0);
        setSyncMsg(`${got} new mail${got === 1 ? "" : "s"}, ${d.drafted} new draft${d.drafted === 1 ? "" : "s"}${d.draftErrors?.length ? `, ${d.draftErrors.length} AI error(s): ${d.draftErrors[0]}` : ""}.`);
      } else setSyncMsg(`Sync failed: ${d.error ?? "unknown error"}`);
      await loadList();
    } finally {
      setSyncing(false);
    }
  };

  if (list && !list.configured) {
    return <div style={{ ...card, padding: "18px", fontSize: "13px", color: "#4a5670" }}>{list.message}</div>;
  }

  const counts = list?.counts ?? {};
  const convs = list?.conversations ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
        <div style={{ fontSize: "12.5px", color: "#4a5670" }}>
          <MailIcon /> <b style={{ color: "#101a33" }}>{list?.mailbox ?? "…"}</b>
          {list?.lastSync && (
            <span style={muted}>
              {" · "}checked {when(list.lastSync.at)}
              {!list.lastSync.ok && <span style={{ color: "#dc2f4a" }}> — last sync failed: {list.lastSync.error}</span>}
            </span>
          )}
        </div>
        <button style={btn("#101a33")} disabled={syncing} onClick={runSync}>
          <RefreshIcon />
          {syncing ? "Checking mail…" : "Check mail now"}
        </button>
      </div>
      {syncMsg && <div style={{ fontSize: "12.5px", color: "#4a5670" }}>{syncMsg}</div>}
      {loadError && <div style={{ fontSize: "12.5px", color: "#dc2f4a" }}>Could not load mail: {loadError}</div>}

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
        {VIEWS.map((v) => (
          <button
            key={v.key}
            onClick={() => { setView(v.key); setSelected(null); }}
            style={{
              ...btnGhost,
              padding: "5px 12px",
              borderColor: view === v.key ? "#4a54e1" : "#d6dbe6",
              color: view === v.key ? "#4a54e1" : "#4a5670",
              background: view === v.key ? "rgba(74,84,225,0.06)" : "#fff",
            }}
          >
            {v.label}
            {counts[v.key] != null && <span style={{ marginLeft: "6px", fontWeight: 800 }}>{counts[v.key]}</span>}
          </button>
        ))}
        <input style={{ ...input, flex: "1 1 200px", minWidth: "160px" }} placeholder="Search name, email, subject, order #" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      <div className="support-split" style={{ display: "grid", gridTemplateColumns: "minmax(260px, 360px) 1fr", gap: "12px", alignItems: "start" }}>
        <div className={selected ? "support-list support-hide-mobile" : "support-list"} style={{ ...card, overflow: "hidden", minWidth: 0 }}>
          {!list && <div style={{ padding: "16px", ...muted }}>Loading…</div>}
          {list && convs.length === 0 && <div style={{ padding: "16px", ...muted }}>Nothing here.</div>}
          {convs.map((c) => (
            <button
              key={c.address || c.latestId}
              onClick={() => setSelected(c.address)}
              style={{
                display: "block", width: "100%", textAlign: "left", padding: "11px 14px", border: "none",
                borderBottom: "1px solid #e6e9f1", cursor: "pointer",
                background: selected === c.address ? "rgba(74,84,225,0.06)" : "#fff",
                borderLeft: selected === c.address ? "3px solid #4a54e1" : "3px solid transparent",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", gap: "8px" }}>
                <span style={{ fontWeight: c.openCount ? 800 : 600, fontSize: "13px", color: "#101a33", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {c.name || c.address}
                  {c.count > 1 && <span style={{ ...muted, fontWeight: 600 }}> ({c.count})</span>}
                </span>
                <span style={{ ...muted, whiteSpace: "nowrap" }}>{when(c.date)}</span>
              </div>
              <div style={{ fontSize: "12.5px", color: "#101a33", margin: "2px 0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.subject || "(no subject)"}</div>
              <div style={{ ...muted, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.snippet}</div>
              <div style={{ display: "flex", gap: "6px", marginTop: "5px", flexWrap: "wrap", alignItems: "center" }}>
                <Badge category={c.category} />
                {c.draft === "pending" && <span style={{ fontSize: "11px", fontWeight: 700, color: "#4a54e1" }}><BotIcon size={12} />Draft ready</span>}
                {c.draft === "failed" && <span style={{ fontSize: "11px", fontWeight: 700, color: "#dc2f4a" }}>Send failed</span>}
                {c.orders.slice(0, 2).map((o) => <span key={o} style={{ fontSize: "11px", color: "#4a5670" }}>{o}</span>)}
                {c.attachments > 0 && <span style={muted}><PaperclipIcon size={11} />{c.attachments}</span>}
              </div>
            </button>
          ))}
        </div>

        <div className={selected ? "" : "support-hide-mobile"} style={{ minWidth: 0 }}>
          {selected ? (
            <ConversationView key={selected} address={selected} onBack={() => setSelected(null)} onChanged={loadList} />
          ) : (
            <div style={{ ...card, padding: "32px", textAlign: "center", ...muted }}>Pick a conversation.</div>
          )}
        </div>
      </div>
      <style>{`
        .support-back { display: none !important; }
        .support-split > * { min-width: 0; }
        @media (max-width: 760px) {
          .support-back { display: inline-flex !important; }
          .support-split { grid-template-columns: 1fr !important; }
          .support-hide-mobile { display: none !important; }
        }
      `}</style>
    </div>
  );
}

function ConversationView({ address, onBack, onChanged }: { address: string; onBack: () => void; onChanged: () => void }) {
  const [data, setData] = useState<ConvResp | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [version, setVersion] = useState(0);
  const load = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/support/email/conversation?address=${encodeURIComponent(address)}`)
      .then(async (r) => {
        const d = await r.json();
        if (cancelled) return;
        if (!r.ok) setError(d.error ?? `HTTP ${r.status}`);
        else setData(d);
      })
      .catch((e) => !cancelled && setError(e instanceof Error ? e.message : "failed to load"));
    return () => {
      cancelled = true;
    };
  }, [address, version]);

  const refresh = useCallback(() => {
    load();
    onChanged();
  }, [load, onChanged]);

  const latestIn = useMemo(() => [...(data?.mails ?? [])].reverse().find((m) => m.direction === "in"), [data]);
  const sentDrafts = (data?.drafts ?? []).filter((d) => d.status === "sent");
  const activeDraft = (data?.drafts ?? []).find((d) => d.status === "pending" || d.status === "failed" || d.status === "sending");

  if (error) return <div style={{ ...card, padding: "16px", color: "#dc2f4a", fontSize: "13px" }}>{error}</div>;
  if (!data) return <div style={{ ...card, padding: "16px", ...muted }}>Loading…</div>;

  const name = latestIn?.from.name || address;
  const orders = [...new Set(data.mails.flatMap((m) => m.orders))];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ ...card, padding: "12px 14px", display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
        <div>
          <button className="support-back" onClick={onBack} style={{ ...btnGhost, padding: "3px 10px", marginRight: "8px" }}>Back</button>
          <span style={{ fontWeight: 800, fontSize: "15px", color: "#101a33" }}>{name}</span>
          <span style={{ ...muted, marginLeft: "6px", wordBreak: "break-all" }}>{address}</span>
          {orders.length > 0 && <span style={{ fontSize: "12px", color: "#4a5670", marginLeft: "8px" }}>Orders: {orders.join(", ")}</span>}
        </div>
        {latestIn && <StatusActions mail={latestIn} onDone={refresh} />}
      </div>

      {data.mails.map((m, i) => (
        <MailCard key={m.id} mail={m} startCollapsed={i < data.mails.length - 2} sentBy={m.direction === "out" ? sentDrafts.find((d) => d.sentAt && Math.abs(new Date(d.sentAt).getTime() - new Date(m.date).getTime()) < 10 * 60000)?.approvedBy : undefined} />
      ))}
      {/* A reply just sent from here shows up as a mail after the next sync; until then, show the sent draft. */}
      {sentDrafts
        .filter((d) => !data.mails.some((m) => m.direction === "out" && d.sentAt && Math.abs(new Date(m.date).getTime() - new Date(d.sentAt).getTime()) < 10 * 60000))
        .map((d) => (
          <div key={d.id} style={{ ...card, padding: "12px 14px", borderColor: "rgba(15,153,96,0.35)" }}>
            <div style={{ fontSize: "12px", color: "#0f9960", fontWeight: 700, marginBottom: "6px" }}>
              <SendIcon size={12} />Sent {d.sentAt ? fullDate(d.sentAt) : ""} to {d.toAddress} · {d.approvedBy === "auto" ? "sent automatically (order status reply)" : `approved by ${d.approvedBy.replace(/^user:/, "")}`}
            </div>
            <pre style={{ whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: "13.5px", margin: 0, color: "#101a33" }}>{d.body}</pre>
          </div>
        ))}

      {/* Keyed by draft so a new draft starts the form fresh. */}
      {latestIn && <DraftPanel key={`${latestIn.id}-${activeDraft?.id ?? "none"}-${activeDraft?.status ?? ""}`} mail={latestIn} draft={activeDraft} onChanged={refresh} />}
    </div>
  );
}

function StatusActions({ mail, onDone }: { mail: Mail; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const set = async (status: "dismissed" | "new") => {
    setBusy(true);
    try {
      const r = await fetch(`/api/support/email/${mail.id}/status`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
      if (!r.ok) alert((await r.json()).error ?? "failed");
      onDone();
    } finally {
      setBusy(false);
    }
  };
  if (mail.status === "new")
    return <button style={btnGhost} disabled={busy} onClick={() => set("dismissed")} title="No reply needed. Discards the draft.">No reply needed</button>;
  return <button style={btnGhost} disabled={busy} onClick={() => set("new")}>Move to Needs reply</button>;
}

function MailCard({ mail, sentBy, startCollapsed }: { mail: Mail; sentBy?: string; startCollapsed: boolean }) {
  const [showHeaders, setShowHeaders] = useState(false);
  const [collapsed, setCollapsed] = useState(startCollapsed);
  const out = mail.direction === "out";
  // Older mails in a long conversation show as one line; click to open.
  if (collapsed) {
    return (
      <button
        onClick={() => setCollapsed(false)}
        style={{ ...card, padding: "9px 14px", borderLeft: `3px solid ${out ? "#c9a24a" : "#4a54e1"}`, textAlign: "left", cursor: "pointer", display: "flex", gap: "10px", alignItems: "center", width: "100%" }}
      >
        <span style={{ fontSize: "11px", fontWeight: 800, color: out ? "#8a5d12" : "#4a54e1", flexShrink: 0 }}>{out ? "US" : "CUSTOMER"}</span>
        <span style={{ fontSize: "12.5px", color: "#4a5670", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>
          {mail.text.replace(/\s+/g, " ").slice(0, 200) || mail.subject}
        </span>
        {mail.attachments.length > 0 && <span style={muted}><PaperclipIcon size={11} />{mail.attachments.length}</span>}
        <span style={{ ...muted, flexShrink: 0 }}>{fullDate(mail.date)}</span>
      </button>
    );
  }
  const row = (label: string, value: string) =>
    value ? (
      <div style={{ display: "flex", gap: "6px", fontSize: "12.5px" }}>
        <span style={{ color: "#8a94aa", minWidth: "74px" }}>{label}</span>
        <span style={{ color: "#101a33", wordBreak: "break-all" }}>{value}</span>
      </div>
    ) : null;

  return (
    <div style={{ ...card, padding: "12px 14px", borderLeft: `3px solid ${out ? "#c9a24a" : "#4a54e1"}` }}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", marginBottom: "6px" }}>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: "11px", fontWeight: 800, color: out ? "#8a5d12" : "#4a54e1" }}>{out ? "US" : "CUSTOMER"}</span>
          <span style={{ fontWeight: 700, fontSize: "14px", color: "#101a33", wordBreak: "break-word" }}>{mail.subject || "(no subject)"}</span>
          {!out && <Badge category={mail.category} />}
          {!out && mail.status === "replied" && <span style={{ fontSize: "11px", color: "#0f9960", fontWeight: 700 }}>Replied</span>}
          {!out && mail.status === "dismissed" && <span style={{ fontSize: "11px", color: "#8a94aa", fontWeight: 700 }}>Dismissed</span>}
        </div>
        <span style={muted}>{fullDate(mail.date)}</span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "2px", marginBottom: "10px" }}>
        {row("From", fmtAddr(mail.from))}
        {row("To", mail.to.map(fmtAddr).join(", "))}
        {row("Cc", mail.cc.map(fmtAddr).join(", "))}
        {row("Bcc", mail.bcc.map(fmtAddr).join(", "))}
        {row("Reply-To", mail.replyTo.map(fmtAddr).join(", "))}
        {row("Delivered-To", mail.deliveredTo)}
        {out && sentBy && row("Sent by", sentBy === "auto" ? "Automatic order status reply" : `${sentBy.replace(/^user:/, "")} (from the dashboard)`)}
        {!out && mail.categoryReason && row("AI note", mail.categoryReason)}
      </div>

      <MailBody emailId={mail.id} html={mail.html} text={mail.text} attachments={mail.attachments} />

      {mail.attachments.length > 0 && (
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "10px" }}>
          {mail.attachments.map((a) => (
            <a
              key={a.index}
              href={`/api/support/email/${mail.id}/attachment/${a.index}`}
              style={{ fontSize: "12px", color: "#4a54e1", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "4px 8px", textDecoration: "none" }}
            >
              <PaperclipIcon size={12} />
              {a.filename} <span style={muted}>{fmtSize(a.size)}</span>
            </a>
          ))}
        </div>
      )}

      <div style={{ display: "flex", gap: "14px", marginTop: "10px" }}>
        <button onClick={() => setShowHeaders(!showHeaders)} style={{ background: "none", border: "none", padding: 0, color: "#4a54e1", fontSize: "12px", fontWeight: 600, cursor: "pointer" }}>
          {showHeaders ? "Hide all headers" : "All headers"}
        </button>
        <a href={`/api/support/email/${mail.id}/raw`} style={{ color: "#4a54e1", fontSize: "12px", fontWeight: 600, textDecoration: "none" }}>
          Download original (.eml)
        </a>
      </div>
      {showHeaders && (
        <div style={{ marginTop: "8px", background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", padding: "8px 10px", maxHeight: "320px", overflow: "auto" }}>
          {mail.headers.map((h, i) => (
            <div key={i} style={{ fontSize: "11.5px", fontFamily: "ui-monospace, monospace", wordBreak: "break-all", color: "#101a33" }}>
              <b>{h.key}:</b> {h.value}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function DraftPanel({ mail, draft, onChanged }: { mail: Mail; draft?: Draft; onChanged: () => void }) {
  const [to, setTo] = useState(draft?.toAddress ?? "");
  const [cc, setCc] = useState((draft?.cc ?? []).join(", "));
  const [subject, setSubject] = useState(draft?.subject ?? "");
  const [body, setBody] = useState(draft?.body ?? "");
  const [instruction, setInstruction] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const call = async (label: string, url: string, init: RequestInit) => {
    setBusy(label);
    setMsg(null);
    try {
      const r = await fetch(url, { headers: { "Content-Type": "application/json" }, ...init });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.ok === false) {
        setMsg(d.error ?? `HTTP ${r.status}`);
        return null;
      }
      return d;
    } finally {
      setBusy(null);
    }
  };

  const aiDraft = async () => {
    if (await call("ai", `/api/support/email/${mail.id}/draft`, { method: "POST", body: JSON.stringify({ instruction }) })) {
      setInstruction("");
      onChanged();
    }
  };
  const manual = async () => {
    if (await call("manual", `/api/support/email/${mail.id}/manual-draft`, { method: "POST" })) onChanged();
  };
  const ccList = () => cc.split(",").map((s) => s.trim()).filter(Boolean);
  const save = async () => {
    if (!draft) return;
    if (await call("save", `/api/support/email/drafts/${draft.id}`, { method: "PUT", body: JSON.stringify({ subject, body, toAddress: to, cc: ccList() }) })) setMsg("Saved.");
  };
  const discard = async () => {
    if (!draft) return;
    if (await call("discard", `/api/support/email/drafts/${draft.id}`, { method: "DELETE" })) onChanged();
  };
  const send = async () => {
    if (!draft) return;
    const d = await call("send", `/api/support/email/drafts/${draft.id}/send`, { method: "POST", body: JSON.stringify({ subject, body, toAddress: to, cc: ccList() }) });
    setConfirming(false);
    if (d) {
      if (d.savedToSent === false) alert(`Reply sent. It could not be saved to the mailbox's Sent folder: ${d.sentFolderError}`);
      onChanged();
    }
  };

  const orders = draft?.context?.orders ?? [];

  if (!draft) {
    return (
      <div style={{ ...card, padding: "14px", display: "flex", flexDirection: "column", gap: "8px" }}>
        <div style={{ fontWeight: 700, fontSize: "13px", color: "#101a33" }}>Reply</div>
        <input style={input} placeholder="Optional instruction for the AI, e.g. 'offer an exchange', 'ask for photos'" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button style={btn("#4a54e1")} disabled={!!busy} onClick={aiDraft}>
            <BotIcon />
            {busy === "ai" ? "Drafting…" : "Draft with AI"}
          </button>
          <button style={btnGhost} disabled={!!busy} onClick={manual}>Write it myself</button>
        </div>
        {msg && <div style={{ fontSize: "12.5px", color: "#dc2f4a" }}>{msg}</div>}
      </div>
    );
  }

  const sending = draft.status === "sending" || busy === "send";
  return (
    <div style={{ ...card, padding: "14px", display: "flex", flexDirection: "column", gap: "8px", borderColor: "rgba(74,84,225,0.35)" }}>
      <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "6px" }}>
        <div style={{ fontWeight: 700, fontSize: "13px", color: "#101a33" }}>
          {draft.createdBy === "ai" ? <><BotIcon />AI draft — check it, edit it, then send</> : "Your reply"}
        </div>
        <span style={muted}>{draft.createdBy === "ai" ? `${draft.model} · ` : ""}{fullDate(draft.createdAt)}</span>
      </div>
      {draft.status === "failed" && <div style={{ fontSize: "12.5px", color: "#dc2f4a" }}>Last send failed: {draft.error}</div>}
      {draft.createdBy === "ai" && (
        <div style={{ fontSize: "12px", color: "#4a5670", background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", padding: "8px 10px" }}>
          {orders.length === 0 ? (
            <span>The AI found no order for this customer. Check any order details before sending.</span>
          ) : (
            orders.map((o) => (
              <div key={o.orderName}>
                <b>{o.orderName}</b> ({o.matchedBy.replace("_", " ")}
                {!o.senderEmailMatches && <span style={{ color: "#b45309" }}>, order email is different from sender</span>}) · {o.items.join(", ")} · ₹{o.totalPrice} {o.payment}
                {o.cancelledInShopify && " · cancelled"}
                {o.shipment ? ` · ${o.shipment.status}${o.shipment.awb ? ` · AWB ${o.shipment.awb}` : ""}${o.shipment.courier ? ` (${o.shipment.courier})` : ""}` : " · not shipped"}
              </div>
            ))
          )}
          {draft.context.instruction && <div>Your instruction: {draft.context.instruction}</div>}
        </div>
      )}
      {draft.context.agents && <AgentsPanel r={draft.context.agents} />}
      <div style={{ display: "grid", gridTemplateColumns: "60px 1fr", gap: "6px", alignItems: "center", fontSize: "12.5px" }}>
        <span style={muted}>To</span>
        <input style={input} value={to} onChange={(e) => setTo(e.target.value)} />
        <span style={muted}>Cc</span>
        <input style={input} value={cc} placeholder="comma separated" onChange={(e) => setCc(e.target.value)} />
        <span style={muted}>Subject</span>
        <input style={input} value={subject} onChange={(e) => setSubject(e.target.value)} />
      </div>
      <textarea style={{ ...input, minHeight: "220px", resize: "vertical", fontSize: "13.5px", lineHeight: 1.5, fontFamily: "inherit" }} value={body} onChange={(e) => setBody(e.target.value)} />
      <div style={muted}>The customer&apos;s mail is quoted below your reply automatically.</div>

      {confirming ? (
        <div style={{ padding: "10px", borderRadius: "8px", background: "rgba(74,84,225,0.06)", border: "1px solid rgba(74,84,225,0.3)" }}>
          <div style={{ fontSize: "12.5px", color: "#101a33", fontWeight: 700, marginBottom: "8px" }}>
            Send this reply to {to}{ccList().length ? ` (cc ${ccList().join(", ")})` : ""}? It cannot be unsent.
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button style={btn("#0f9960")} disabled={sending} onClick={send}>
              <SendIcon />
              {sending ? "Sending…" : "Yes, send"}
            </button>
            <button style={btnGhost} disabled={sending} onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
          <button style={btn("#0f9960")} disabled={!!busy || sending || !body.trim()} onClick={() => setConfirming(true)}>
            <SendIcon />
            Approve &amp; Send
          </button>
          <button style={btnGhost} disabled={!!busy} onClick={save}>{busy === "save" ? "Saving…" : "Save edits"}</button>
          <button style={{ ...btnGhost, color: "#dc2f4a" }} disabled={!!busy} onClick={discard}>Discard</button>
        </div>
      )}

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", borderTop: "1px solid #e6e9f1", paddingTop: "8px" }}>
        <input style={{ ...input, flex: "1 1 220px" }} placeholder="Ask the AI to rewrite, e.g. 'shorter', 'in Hindi', 'offer an exchange'" value={instruction} onChange={(e) => setInstruction(e.target.value)} />
        <button style={btnGhost} disabled={!!busy} onClick={aiDraft}>
          <RefreshIcon />
          {busy === "ai" ? "Rewriting…" : "New AI draft"}
        </button>
      </div>
      {msg && <div style={{ fontSize: "12.5px", color: msg === "Saved." ? "#0f9960" : "#dc2f4a" }}>{msg}</div>}
    </div>
  );
}

function AgentsPanel({ r }: { r: AgentsReport }) {
  const d = DECISION_STYLE[r.decision] ?? { label: r.decision, color: "#4a5670" };
  const reasons = r.holdReasons ?? r.verify.problems;
  return (
    <div style={{ fontSize: "12px", color: "#4a5670", background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "8px", padding: "8px 10px", display: "grid", gap: "4px" }}>
      <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
        <BotIcon size={12} />
        <b style={{ color: "#101a33" }}>Agents:</b>
        <span>{r.intent.replace(/_/g, " ")}</span>
        <span style={{ fontWeight: 700, color: d.color }}>{d.label}{r.actionType ? ` (${r.actionType})` : ""}</span>
        {r.fee != null && <span>fee ₹{r.fee}</span>}
        <span style={{ color: "#8a94aa" }}>{Math.round(r.confidence * 100)}% sure</span>
      </div>
      {r.summary && <div>{r.summary}</div>}
      {r.policyClause && <div><b>Policy:</b> {r.policyClause}</div>}
      {r.vision?.ran && <div><b>Photo check ({r.vision.customerImages}):</b> {r.vision.condition}, damage {r.vision.damageKind}, matches product {r.vision.matchesOrderedProduct}, packaging {r.vision.originalPackaging} · {r.vision.summary}</div>}
      {r.vision?.error && <div style={{ color: "#dc2f4a" }}>Photo check failed: {r.vision.error}</div>}
      {r.vision && r.vision.skipped.length > 0 && <div>Not inspected: {r.vision.skipped.join("; ")}</div>}
      {reasons.length > 0 && <div style={{ color: "#b45309" }}><b>Not sent automatically:</b> {reasons.join("; ")}</div>}
    </div>
  );
}
