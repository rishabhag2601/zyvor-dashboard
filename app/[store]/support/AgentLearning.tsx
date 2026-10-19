"use client";
import { useCallback, useEffect, useState } from "react";
import { BotIcon, RefreshIcon } from "@/app/components/Icons";

// Customer Support → Agent Learning (2026-10-19). The support agents learn
// from every reply the team sends: what was changed in the AI draft becomes
// style-guide rules, and similar past replies become examples. This tab shows
// how close each kind of mail is to going out unchanged, the rules learned so
// far (editable), and the per-kind auto-send switches (admins).

const card = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" } as const;
const input = { background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "7px 10px", color: "#101a33", fontSize: "13px", outline: "none" } as const;
const btn = (bg: string, color = "#fff") => ({ padding: "7px 14px", borderRadius: "7px", border: "none", background: bg, color, fontSize: "12.5px", fontWeight: 700, cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "6px" } as const);
const btnGhost = { padding: "5px 10px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "#fff", color: "#4a5670", fontSize: "12px", fontWeight: 700, cursor: "pointer" } as const;
const muted = { color: "#8a94aa", fontSize: "12px" } as const;

const INTENT_LABEL: Record<string, string> = {
  order_status: "Order status", return: "Return", exchange: "Exchange", refund: "Refund", damaged_or_defective: "Damaged / defective",
  wrong_item: "Wrong item", cancel: "Cancellation", address_change: "Address change", product_question: "Product question", other: "Other",
};
const CHANGE_STYLE: Record<string, { label: string; color: string; bg: string }> = {
  none: { label: "Sent unchanged", color: "#0f9960", bg: "rgba(15,153,96,0.1)" },
  minor: { label: "Small edit", color: "#2a78d6", bg: "rgba(42,120,214,0.1)" },
  major: { label: "Big edit", color: "#b45309", bg: "rgba(245,158,11,0.12)" },
  rewritten: { label: "Rewritten", color: "#dc2f4a", bg: "rgba(220,47,74,0.1)" },
  manual: { label: "Written by team", color: "#4a5670", bg: "#f1f3f8" },
  approved: { label: "Sent (original not kept)", color: "#4a5670", bg: "#f1f3f8" },
};

interface Readiness { intent: string; reviewed: number; unchanged: number; minor: number; major: number; rate: number; ready: boolean; auto: boolean }
interface Rule { id: string; text: string; count: number; source: "learned" | "owner"; updatedAt: string }
interface Lesson {
  id: number; emailId: number; intent: string; kind: string; changeLevel: string; similarity: number; status: string; error: string;
  lessons: string[]; aiDraft: string; finalReply: string; customerText: string; sentBy: string; createdAt: string;
}
interface Data {
  readiness: Readiness[]; threshold: { samples: number; rate: number }; guide: { rules: Rule[]; updatedAt: string | null };
  autoIntents: string[]; counts: Record<string, number>; lessons: Lesson[];
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const fullDate = (iso: string) => new Date(iso).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

export default function AgentLearning() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [newRule, setNewRule] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [open, setOpen] = useState<number | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/support/learning", { cache: "no-store" });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      setData(j);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const patch = async (body: object) => {
    setBusy(true);
    try {
      const r = await fetch("/api/support/learning", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
      await load();
      return true;
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const toggleAuto = (intent: string, on: boolean) => {
    if (!data) return;
    const label = INTENT_LABEL[intent] ?? intent;
    if (!confirm(on ? `Let the agents send "${label}" replies without a person? Every reply is still checked by the verifier first.` : `Stop auto-sending "${label}" replies? They will wait for Approve & Send.`)) return;
    patch({ autoIntents: on ? [...data.autoIntents, intent] : data.autoIntents.filter((x) => x !== intent) });
  };

  if (error) return <div style={{ ...card, padding: "18px", color: "#dc2f4a", fontSize: "13px" }}>Could not load agent learning: {error}</div>;
  if (!data) return <div style={{ ...card, padding: "18px", ...muted }}>Loading…</div>;

  const rows = [...data.readiness].sort((a, b) => b.reviewed - a.reviewed);
  const totalReviewed = rows.reduce((n, r) => n + r.reviewed, 0);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {/* On a phone the bar goes on its own line under the name and switch. */}
      <style>{`.al-row{display:grid;grid-template-columns:minmax(100px,160px) 1fr 104px;gap:4px 12px;align-items:center}
@media (max-width:640px){.al-row{grid-template-columns:1fr 104px}.al-row>.al-bar{grid-column:1/-1;grid-row:2}}`}</style>
      <div style={{ ...card, padding: "16px 18px", display: "flex", gap: "14px", alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "1 1 320px", minWidth: 0 }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 700, color: "#101a33", fontSize: "15px" }}><BotIcon size={16} /> How the agents learn</div>
          <p style={{ margin: "6px 0 0", color: "#4a5670", fontSize: "13px", lineHeight: 1.55 }}>
            Every reply you send from the inbox is compared with the AI&apos;s draft. What you changed becomes rules below, and your past replies to similar mails are shown to the Reply Writer as examples.
            A kind of mail is <b>ready</b> when at least {data.threshold.samples} of its drafts were reviewed and {pct(data.threshold.rate)} went out unchanged or with a small edit. Then you can switch on auto-send for it.
            Policy and order facts are still checked by code before anything is sent.
          </p>
        </div>
        <div style={{ display: "flex", gap: "18px", alignItems: "center" }}>
          <div><div style={{ fontSize: "22px", fontWeight: 800, color: "#101a33" }}>{data.counts.learned ?? 0}</div><div style={muted}>replies learned</div></div>
          <div><div style={{ fontSize: "22px", fontWeight: 800, color: "#101a33" }}>{data.counts.pending ?? 0}</div><div style={muted}>waiting (every 5 min)</div></div>
          <div><div style={{ fontSize: "22px", fontWeight: 800, color: "#101a33" }}>{data.guide.rules.length}</div><div style={muted}>rules</div></div>
          <button style={btnGhost} onClick={load} disabled={busy}><RefreshIcon size={13} /></button>
        </div>
      </div>

      <div style={{ ...card, padding: "16px 18px" }}>
        <div style={{ fontWeight: 700, color: "#101a33", fontSize: "14px", marginBottom: "4px" }}>Readiness by kind of mail</div>
        <div style={{ ...muted, marginBottom: "12px" }}>Last 30 reviewed AI drafts of each kind. {totalReviewed === 0 && "Nothing reviewed yet: send a few replies from the inbox."}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          {rows.map((r) => {
            const fill = r.reviewed ? r.rate : 0;
            const color = r.ready ? "#0f9960" : fill >= 0.6 ? "#2a78d6" : "#c9a24a";
            return (
              <div key={r.intent} className="al-row">
                <div style={{ fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{INTENT_LABEL[r.intent] ?? r.intent}</div>
                <div className="al-bar" style={{ minWidth: 0 }}>
                  <div style={{ height: "8px", background: "#f1f3f8", borderRadius: "4px", overflow: "hidden", position: "relative" }}>
                    <div style={{ width: pct(fill), height: "100%", background: color }} />
                    <div style={{ position: "absolute", left: pct(data.threshold.rate), top: 0, bottom: 0, width: "2px", background: "#101a33", opacity: 0.25 }} />
                  </div>
                  <div style={{ ...muted, fontSize: "11.5px", marginTop: "3px" }}>
                    {r.reviewed ? `${pct(r.rate)} good of ${r.reviewed} · ${r.unchanged} unchanged, ${r.minor} small, ${r.major} big edits` : "no reviewed drafts yet"}
                    {!r.ready && r.reviewed > 0 && r.reviewed < data.threshold.samples && ` · ${data.threshold.samples - r.reviewed} more needed`}
                  </div>
                </div>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: r.auto ? "#0f9960" : "#4a5670", fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap" }} title={r.ready ? "Ready for auto-send" : "Not enough good drafts yet"}>
                  <input type="checkbox" checked={r.auto} disabled={busy} onChange={(e) => toggleAuto(r.intent, e.target.checked)} />
                  {r.auto ? "Auto-send" : r.ready ? "Ready" : "Manual"}
                </label>
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ ...card, padding: "16px 18px" }}>
        <div style={{ fontWeight: 700, color: "#101a33", fontSize: "14px", marginBottom: "4px" }}>Style guide</div>
        <div style={{ ...muted, marginBottom: "12px" }}>The Reply Writer follows these on every draft. Learned rules update as you keep editing; a rule you remove is never learned again; a rule you edit or add stays as you wrote it.</div>
        {data.guide.rules.length === 0 && <div style={{ ...muted, marginBottom: "10px" }}>No rules yet. They appear a few minutes after you send edited replies.</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
          {data.guide.rules.map((r) => (
            <div key={r.id} style={{ display: "flex", gap: "10px", alignItems: "center", padding: "8px 10px", background: "#f7f8fc", borderRadius: "8px" }}>
              {editing?.id === r.id ? (
                <>
                  <input style={{ ...input, flex: 1 }} value={editing.text} onChange={(e) => setEditing({ id: r.id, text: e.target.value })} />
                  <button style={btn("#4a54e1")} disabled={busy} onClick={async () => { if (await patch({ editRule: editing })) setEditing(null); }}>Save</button>
                  <button style={btnGhost} onClick={() => setEditing(null)}>Cancel</button>
                </>
              ) : (
                <>
                  <div style={{ flex: 1, minWidth: 0, fontSize: "13px", color: "#101a33" }}>{r.text}</div>
                  <span style={{ ...muted, whiteSpace: "nowrap" }}>{r.source === "owner" ? "yours" : `from ${r.count} edit${r.count === 1 ? "" : "s"}`}</span>
                  <button style={btnGhost} onClick={() => setEditing({ id: r.id, text: r.text })}>Edit</button>
                  <button style={btnGhost} disabled={busy} onClick={() => confirm("Remove this rule?") && patch({ removeRule: r.id })}>Remove</button>
                </>
              )}
            </div>
          ))}
        </div>
        <div style={{ display: "flex", gap: "8px", marginTop: "10px" }}>
          <input style={{ ...input, flex: 1, minWidth: 0 }} placeholder="Add your own rule, e.g. Always greet with the customer's first name" value={newRule} onChange={(e) => setNewRule(e.target.value)} />
          <button style={btn("#4a54e1")} disabled={busy || !newRule.trim()} onClick={async () => { if (await patch({ addRule: newRule })) setNewRule(""); }}>Add</button>
        </div>
      </div>

      <div style={{ ...card, padding: "16px 18px" }}>
        <div style={{ fontWeight: 700, color: "#101a33", fontSize: "14px", marginBottom: "12px" }}>Recent replies the agents learned from</div>
        {data.lessons.length === 0 && <div style={muted}>None yet.</div>}
        <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          {data.lessons.map((l) => {
            const st = CHANGE_STYLE[l.kind === "edited" ? l.changeLevel : l.kind] ?? CHANGE_STYLE.manual;
            return (
              <div key={l.id} style={{ border: "1px solid #e6e9f1", borderRadius: "10px", padding: "10px 12px" }}>
                <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", cursor: "pointer" }} onClick={() => setOpen(open === l.id ? null : l.id)}>
                  <span style={{ fontSize: "11.5px", fontWeight: 700, color: st.color, background: st.bg, padding: "2px 8px", borderRadius: "999px" }}>{st.label}</span>
                  {l.intent && <span style={{ fontSize: "12px", color: "#4a5670", fontWeight: 600 }}>{INTENT_LABEL[l.intent] ?? l.intent}</span>}
                  <span style={{ flex: 1, minWidth: 0, fontSize: "12.5px", color: "#101a33", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.customerText.split("\n")[0]}</span>
                  <span style={muted}>{l.status === "pending" ? "learning…" : l.status === "failed" ? "failed" : ""} {fullDate(l.createdAt)}</span>
                </div>
                {l.lessons.length > 0 && <ul style={{ margin: "6px 0 0", paddingLeft: "18px", color: "#4a5670", fontSize: "12.5px" }}>{l.lessons.map((x, i) => <li key={i}>{x}</li>)}</ul>}
                {l.error && <div style={{ color: "#dc2f4a", fontSize: "12px", marginTop: "4px" }}>{l.error}</div>}
                {open === l.id && (
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(260px,1fr))", gap: "10px", marginTop: "10px" }}>
                    <div><div style={{ ...muted, fontWeight: 700, marginBottom: "4px" }}>AI draft</div><pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: "12.5px", color: "#4a5670", background: "#f7f8fc", padding: "8px", borderRadius: "6px" }}>{l.aiDraft || "(not kept)"}</pre></div>
                    <div><div style={{ ...muted, fontWeight: 700, marginBottom: "4px" }}>What you sent</div><pre style={{ margin: 0, whiteSpace: "pre-wrap", fontFamily: "inherit", fontSize: "12.5px", color: "#101a33", background: "#f7f8fc", padding: "8px", borderRadius: "6px" }}>{l.finalReply}</pre></div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
