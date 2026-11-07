"use client";
import { useState, useEffect, useCallback, useMemo } from "react";

const card = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" } as const;
const input = { background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "7px 10px", color: "#101a33", fontSize: "13px", outline: "none" } as const;
const btn = (bg: string, color = "#fff") => ({ padding: "6px 14px", borderRadius: "7px", border: "none", background: bg, color, fontSize: "12px", fontWeight: 700, cursor: "pointer" } as const);
const btnGhost = { padding: "6px 14px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "#fff", color: "#4a5670", fontSize: "12px", fontWeight: 700, cursor: "pointer" } as const;

const CLASS_COLOR: Record<string, { bg: string; border: string; text: string }> = {
  GOOD: { bg: "rgba(15, 153, 96,0.12)", border: "rgba(15, 153, 96,0.3)", text: "#0f9960" },
  SPAM: { bg: "rgba(245,158,11,0.12)", border: "rgba(245,158,11,0.3)", text: "#b45309" },
  NEGATIVE: { bg: "rgba(220, 47, 74,0.12)", border: "rgba(220, 47, 74,0.3)", text: "#dc2f4a" },
  "": { bg: "rgba(148,160,184,0.12)", border: "rgba(148,160,184,0.3)", text: "#4a5670" },
};

type Platform = "facebook" | "instagram";
const PLATFORM_LABEL: Record<Platform, string> = { facebook: "Facebook", instagram: "Instagram" };
const PLATFORM_COLOR: Record<Platform, string> = { facebook: "#1877f2", instagram: "#c13584" };
const INTENT_LABEL: Record<string, string> = {
  COMPLIMENT: "Compliment",
  PRODUCT_QUESTION: "Product question",
  SIZE_FIT: "Size / fit",
  PRICE_BUY: "Price / buy",
  TAG: "Tag only",
  ORDER_STATUS: "Order status",
  COMPLAINT: "Complaint",
  OTHER: "Other",
};
const ATTACK_LABEL: Record<string, string> = { ABUSE: "Abuse", BRAND_ATTACK: "Brand attack", PROMO_SPAM: "Promo spam" };

interface AdComment {
  id: string;
  postId: string;
  platform: Platform;
  source: "ad" | "organic";
  postTitle: string;
  permalink: string;
  intent: string;
  answerable: boolean;
  replyText: string;
  repliedBy: string;
  autoBlocker: string | null;
  adId: string;
  adName: string;
  parentId: string;
  fromId: string;
  fromName: string;
  message: string;
  createdTime: string;
  likeCount: number;
  commentCount: number;
  isHidden: boolean;
  classification: "GOOD" | "SPAM" | "NEGATIVE" | "";
  classifiedReason: string;
  suggestedReply: string;
  language: string;
  messageEn: string;
  suggestedReplyEn: string;
  attackType: string;
  productId: string;
  status: string;
}
interface AdRef { adId: string; adName: string; postId: string }
interface ScopeStatus { ok: boolean; read: boolean; manage: boolean; igRead: boolean; igManage: boolean; missing: string[]; error?: string; checkedAt: string }
interface StatusResp {
  scope: ScopeStatus;
  canRead: boolean;
  canModerate: boolean;
  platforms: Record<Platform, { canRead: boolean; canModerate: boolean }>;
  counts: { total: number; needsAction: number; spam: number; negative: number; hidden: number; autoReplied: number; facebook: number; instagram: number };
  lastSyncedAt: string | null;
}
interface SettingsResp { autoHideSpam: boolean; autoDeleteAttacks: boolean }
interface Readiness { intent: string; reviewed: number; unchanged: number; minor: number; major: number; rate: number; ready: boolean; auto: boolean }
interface LearningResp {
  readiness: Readiness[];
  threshold: { samples: number; rate: number };
  guide: { rules: { id: string; text: string; count: number; source: "learned" | "owner" }[] };
  autoIntents: string[];
  counts: Record<string, number>;
}

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

export default function AdComments() {
  const [status, setStatus] = useState<StatusResp | null>(null);
  const [settings, setSettings] = useState<SettingsResp | null>(null);
  const [comments, setComments] = useState<AdComment[]>([]);
  const [ads, setAds] = useState<AdRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [filterClass, setFilterClass] = useState("");
  const [filterAd, setFilterAd] = useState("");
  const [filterPlatform, setFilterPlatform] = useState("");
  const [filterSource, setFilterSource] = useState("");
  const [filterHidden, setFilterHidden] = useState("");
  const [filterNeedsAction, setFilterNeedsAction] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingReply, setEditingReply] = useState<Record<string, string>>({});
  // Comment translations the user opened (id → English), and draft
  // translations keyed by the exact draft text they were made from.
  const [commentEn, setCommentEn] = useState<Record<string, string>>({});
  const [replyEn, setReplyEn] = useState<Record<string, { text: string; en: string }>>({});
  const [translating, setTranslating] = useState<string | null>(null);

  const loadStatus = useCallback(async (force = false) => {
    const r = await fetch(`/api/ad-comments/status${force ? "?force=true" : ""}`).then((res) => res.json());
    setStatus(r);
  }, []);

  const loadSettings = useCallback(async () => {
    const r = await fetch("/api/ad-comments/settings").then((res) => res.json());
    setSettings(r);
  }, []);
  const [learning, setLearning] = useState<LearningResp | null>(null);
  const [newRule, setNewRule] = useState("");
  const loadLearning = useCallback(async () => {
    const r = await fetch("/api/ad-comments/learning").then((res) => res.json());
    if (r.readiness) setLearning(r);
  }, []);
  const patchLearning = useCallback(async (body: Record<string, unknown>) => {
    const r = await fetch("/api/ad-comments/learning", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((res) => res.json());
    if (!r.ok) alert(r.error ?? "Could not save");
    await loadLearning();
  }, [loadLearning]);

  const loadComments = useCallback(async () => {
    const qs = new URLSearchParams();
    if (filterClass) qs.set("classification", filterClass);
    if (filterAd) qs.set("adId", filterAd);
    if (filterHidden) qs.set("hidden", filterHidden);
    if (filterNeedsAction) qs.set("needsAction", "true");
    if (filterPlatform) qs.set("platform", filterPlatform);
    if (filterSource) qs.set("source", filterSource);
    const r = await fetch(`/api/ad-comments?${qs.toString()}`).then((res) => res.json());
    setComments(r.comments ?? []);
    setAds(r.ads ?? []);
  }, [filterClass, filterAd, filterHidden, filterNeedsAction, filterPlatform, filterSource]);

  useEffect(() => {
    setLoading(true);
    Promise.all([loadStatus(), loadSettings(), loadComments(), loadLearning()]).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    loadComments();
  }, [loadComments]);

  const runSync = useCallback(async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const r = await fetch("/api/ad-comments/sync", { method: "POST" }).then((res) => res.json());
      const summary = `${r.postsSeen ?? 0} posts, ${r.commentsSeen ?? 0} comments, ${r.newComments ?? 0} new, ${r.classified ?? 0} classified, ${r.autoReplied ?? 0} auto-replied, ${r.autoHidden ?? 0} auto-hidden, ${r.autoDeleted ?? 0} deleted.${r.catalogError ? ` Prices unavailable: ${r.catalogError}.` : ""}${r.learnError ? ` Learning failed: ${r.learnError}.` : ""}`;
      if (r.ok) setSyncMsg(`Synced: ${summary}`);
      else if (r.postsSeen) setSyncMsg(`Partly synced: ${summary} Problem: ${r.error ?? r.reason}`);
      else if (r.reason === "permission_pending") setSyncMsg(`No comments could be read: ${r.error ?? "Meta permissions missing"}.`);
      else setSyncMsg(`Sync failed: ${r.error ?? r.reason ?? "unknown error"}`);
      await Promise.all([loadStatus(true), loadComments(), loadLearning()]);
    } finally {
      setSyncing(false);
    }
  }, [loadStatus, loadComments, loadLearning]);

  const toggleSetting = useCallback(async (key: "autoHideSpam" | "autoDeleteAttacks", value: boolean) => {
    setSettings((s) => (s ? { ...s, [key]: value } : s));
    const r = await fetch("/api/ad-comments/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: value }),
    }).then((res) => res.json());
    if (r.error) {
      alert(r.error);
      await loadSettings();
    } else setSettings(r);
  }, [loadSettings]);

  async function act(id: string, path: string, body: Record<string, unknown> = {}): Promise<{ ok: boolean; reason?: string; error?: string }> {
    setBusyId(id);
    try {
      const r = await fetch(`/api/ad-comments/${id}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).then((res) => res.json());
      return r;
    } finally {
      setBusyId(null);
    }
  }

  async function translate(c: AdComment, what: "comment" | "reply", text?: string): Promise<string | null> {
    setTranslating(`${what}:${c.id}`);
    try {
      const r = await fetch(`/api/ad-comments/${c.id}/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ what, text }),
      }).then((res) => res.json());
      if (!r.ok) {
        alert(`Translation failed: ${r.error ?? "unknown error"}`);
        return null;
      }
      return r.english as string;
    } finally {
      setTranslating(null);
    }
  }
  const toggleCommentEn = async (c: AdComment) => {
    if (commentEn[c.id] !== undefined) {
      setCommentEn((s) => { const n = { ...s }; delete n[c.id]; return n; });
      return;
    }
    const en = c.messageEn || (await translate(c, "comment"));
    if (en) setCommentEn((s) => ({ ...s, [c.id]: en }));
  };
  const translateDraft = async (c: AdComment, text: string) => {
    const en = await translate(c, "reply", text);
    if (en) setReplyEn((s) => ({ ...s, [c.id]: { text, en } }));
  };
  // English shown beside the reply box. stale = the draft was edited after
  // the last translation, so the text shown may no longer match it.
  function draftEnglish(c: AdComment, draft: string): { en: string; stale: boolean } {
    const mine = replyEn[c.id];
    if (mine && mine.text === draft) return { en: mine.en, stale: false };
    if (draft === c.suggestedReply && c.suggestedReplyEn) return { en: c.suggestedReplyEn, stale: false };
    if (draft === c.suggestedReply && c.language === "English") return { en: draft, stale: false };
    return { en: mine?.en || (draft !== c.suggestedReply ? c.suggestedReplyEn : ""), stale: true };
  }

  const doReply = async (c: AdComment) => {
    const message = (editingReply[c.id] ?? c.suggestedReply).trim();
    if (!message) return;
    const r = await act(c.id, "reply", { message }) as { ok: boolean; reason?: string; error?: string; learnError?: string };
    if (r.ok && r.learnError) alert(`Reply posted, but it could not be saved for the agent to learn from: ${r.learnError}`);
    if (r.ok) await Promise.all([loadComments(), loadLearning()]);
    else alert(`Reply failed: ${r.error ?? r.reason ?? "unknown error"}`);
  };
  const doHide = async (c: AdComment, hidden: boolean) => {
    const r = await act(c.id, "hide", { hidden });
    if (r.ok) await loadComments();
    else alert(`${hidden ? "Hide" : "Unhide"} failed: ${r.error ?? r.reason ?? "unknown error"}`);
  };
  const doDismiss = async (c: AdComment) => {
    const r = await act(c.id, "dismiss");
    if (r.ok) await loadComments();
  };
  const doDelete = async (c: AdComment) => {
    const r = await act(c.id, "delete", { confirm: true });
    setConfirmDeleteId(null);
    if (r.ok) await loadComments();
    else alert(`Delete failed: ${r.error ?? r.reason ?? "unknown error"}`);
  };

  // One group per post (an ad's Facebook post and its Instagram media are
  // separate posts with separate threads).
  const grouped = useMemo(() => {
    const byPost = new Map<string, AdComment[]>();
    for (const c of comments) {
      const key = `${c.platform}:${c.postId}`;
      if (!byPost.has(key)) byPost.set(key, []);
      byPost.get(key)!.push(c);
    }
    return [...byPost.entries()];
  }, [comments]);

  const canRead = !!status?.canRead;
  const canModerateOn = (p: Platform) => !!status?.platforms?.[p]?.canModerate;
  const missing = status?.scope.missing ?? [];

  return (
    <div style={{ maxWidth: "980px", margin: "0 auto", padding: "16px", display: "flex", flexDirection: "column", gap: "16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700, color: "#101a33", margin: 0 }}>Social Comments</h2>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          {status && (
            <span
              style={{
                fontSize: "11px", fontWeight: 700, padding: "4px 10px", borderRadius: "20px",
                background: missing.length === 0 ? "rgba(15, 153, 96,0.12)" : "rgba(245,158,11,0.12)",
                color: missing.length === 0 ? "#0f9960" : "#b45309",
                border: `1px solid ${missing.length === 0 ? "rgba(15, 153, 96,0.3)" : "rgba(245,158,11,0.3)"}`,
              }}
            >
              ● {missing.length === 0 ? "Live" : canRead ? "Partly live" : "Pending Meta permissions"}
            </span>
          )}
          <button style={btn("#25D366", "#062b16")} disabled={syncing} onClick={runSync}>
            {syncing ? "Syncing…" : "Sync now"}
          </button>
        </div>
      </div>

      {!loading && status && missing.length > 0 && (
        <div style={{ ...card, border: "1px solid rgba(245,158,11,0.4)", background: "rgba(245,158,11,0.08)", padding: "14px 16px" }}>
          <div style={{ fontWeight: 700, color: "#92400e", fontSize: "13px", marginBottom: "4px" }}>
            The Meta token is missing: {missing.join(", ")}.
          </div>
          <div style={{ fontSize: "12.5px", color: "#78450f" }}>
            Facebook: {status.platforms.facebook.canModerate ? "live" : status.platforms.facebook.canRead ? "read only" : "off"}. Instagram:{" "}
            {status.platforms.instagram.canModerate ? "live" : status.platforms.instagram.canRead ? "read only" : "off"}. Add the missing permissions to the
            system user token (Business Settings), update ZYVOR_ADS_TOKEN and restart the dashboard. Comments then appear here on the next sync.
            {status.scope.error ? ` (${status.scope.error})` : ""} Checked {timeAgo(status.scope.checkedAt)}.
          </div>
        </div>
      )}
      {syncMsg && (
        <div style={{ fontSize: "12.5px", color: "#4a5670" }}>{syncMsg}</div>
      )}

      {status && (
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", fontSize: "12px", color: "#4a5670" }}>
          <span>Total: <b style={{ color: "#101a33" }}>{status.counts.total}</b></span>
          <span>Needs action: <b style={{ color: "#101a33" }}>{status.counts.needsAction}</b></span>
          <span>Spam: <b style={{ color: "#101a33" }}>{status.counts.spam}</b></span>
          <span>Negative: <b style={{ color: "#101a33" }}>{status.counts.negative}</b></span>
          <span>Hidden: <b style={{ color: "#101a33" }}>{status.counts.hidden}</b></span>
          <span>Auto-replied: <b style={{ color: "#101a33" }}>{status.counts.autoReplied}</b></span>
          <span>Facebook: <b style={{ color: "#101a33" }}>{status.counts.facebook}</b></span>
          <span>Instagram: <b style={{ color: "#101a33" }}>{status.counts.instagram}</b></span>
          {status.lastSyncedAt && <span>Last synced: {timeAgo(status.lastSyncedAt)}</span>}
        </div>
      )}

      <div style={{ ...card, padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ fontWeight: 700, fontSize: "13px", color: "#101a33" }}>Moderation</div>
        <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "12.5px", color: "#374151" }}>
          <input type="checkbox" checked={!!settings?.autoDeleteAttacks} onChange={(e) => toggleSetting("autoDeleteAttacks", e.target.checked)} />
          <span>
            Auto-delete abuse, brand attacks and promo spam (permanent)
            <span style={{ display: "block", color: "#8a94aa", fontSize: "11.5px" }}>
              Bad words, insults, &quot;fake / scam / 20 rupees mein milta hai&quot; taunts, promotions and bots. A second AI check must agree before anything is deleted, and a
              customer&apos;s own complaint (order not arrived, damaged, courier) is never deleted. The deleted text stays in the log. Admins only.
            </span>
          </span>
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12.5px", color: "#374151" }}>
          <input type="checkbox" checked={!!settings?.autoHideSpam} onChange={(e) => toggleSetting("autoHideSpam", e.target.checked)} />
          Auto-hide obvious SPAM: links, phone numbers, promo phrases (hide only; spam flagged only by AI waits for a person)
        </label>
      </div>

      {learning && (
        <div style={{ ...card, padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px" }}>
          <div style={{ fontWeight: 700, fontSize: "13px", color: "#101a33" }}>Agent learning</div>
          <div style={{ fontSize: "12px", color: "#4a5670" }}>
            The agent learns from every reply you send (Approve &amp; Send, or typed on Instagram / Facebook). A reply type is ready when at least {learning.threshold.samples} of
            your replies went out unchanged or with small edits {Math.round(learning.threshold.rate * 100)}% of the time. Switch auto-reply on per type when you are happy.
            Every auto-reply also passes a fact check and the safety checks first (top-level comments under 48h, max 1 per person per day).
          </div>
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "12.5px" }}>
              <thead>
                <tr style={{ color: "#8a94aa", textAlign: "left" }}>
                  <th style={{ padding: "4px 8px" }}>Reply type</th>
                  <th style={{ padding: "4px 8px" }}>Your replies</th>
                  <th style={{ padding: "4px 8px" }}>Sent as drafted</th>
                  <th style={{ padding: "4px 8px" }}>Status</th>
                  <th style={{ padding: "4px 8px" }}>Auto-reply</th>
                </tr>
              </thead>
              <tbody>
                {learning.readiness.map((r) => (
                  <tr key={r.intent} style={{ borderTop: "1px solid #e6e9f1" }}>
                    <td style={{ padding: "6px 8px", fontWeight: 600, color: "#101a33" }}>{INTENT_LABEL[r.intent] ?? r.intent}</td>
                    <td style={{ padding: "6px 8px" }}>{r.reviewed}</td>
                    <td style={{ padding: "6px 8px" }}>{r.reviewed ? `${Math.round(r.rate * 100)}% (${r.unchanged} unchanged, ${r.minor} small edits)` : "—"}</td>
                    <td style={{ padding: "6px 8px", color: r.ready ? "#0f9960" : "#8a94aa", fontWeight: 600 }}>
                      {r.ready ? "Ready" : `Learning (${r.reviewed}/${learning.threshold.samples})`}
                    </td>
                    <td style={{ padding: "6px 8px" }}>
                      <label style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                        <input
                          type="checkbox"
                          checked={r.auto}
                          onChange={(e) => {
                            if (e.target.checked && !r.ready && !confirm(`${INTENT_LABEL[r.intent] ?? r.intent} is still learning (${r.reviewed} replies so far). Switch auto-reply on anyway?`)) return;
                            patchLearning({ autoIntents: e.target.checked ? [...learning.autoIntents, r.intent] : learning.autoIntents.filter((x) => x !== r.intent) });
                          }}
                        />
                        {r.auto ? "On" : "Off"}
                      </label>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ fontSize: "12px", fontWeight: 700, color: "#4a5670" }}>
            What it learned from you ({learning.guide.rules.length} rules{learning.counts.pending ? `, ${learning.counts.pending} replies waiting to be learned` : ""})
          </div>
          {learning.guide.rules.length === 0 && <div style={{ fontSize: "12px", color: "#8a94aa" }}>Nothing yet. Edit and send a few drafts; rules appear after the next sync.</div>}
          {learning.guide.rules.map((r) => (
            <div key={r.id} style={{ display: "flex", justifyContent: "space-between", gap: "8px", fontSize: "12.5px", color: "#374151" }}>
              <span>
                {r.text} <span style={{ color: "#8a94aa", fontSize: "11px" }}>{r.source === "owner" ? "(your rule)" : `(from ${r.count} replies)`}</span>
              </span>
              <button style={{ ...btnGhost, padding: "2px 8px", fontSize: "11px" }} onClick={() => patchLearning({ removeRule: r.id })}>Remove</button>
            </div>
          ))}
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
            <input style={{ ...input, flex: "1 1 240px" }} placeholder="Add your own rule, e.g. Always reply to compliments with a heart emoji" value={newRule} onChange={(e) => setNewRule(e.target.value)} />
            <button style={btnGhost} disabled={!newRule.trim()} onClick={async () => { await patchLearning({ addRule: newRule }); setNewRule(""); }}>Add rule</button>
          </div>
        </div>
      )}

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <select style={input} value={filterClass} onChange={(e) => setFilterClass(e.target.value)}>
          <option value="">All classifications</option>
          <option value="GOOD">Good</option>
          <option value="SPAM">Spam</option>
          <option value="NEGATIVE">Negative</option>
        </select>
        <select style={input} value={filterPlatform} onChange={(e) => setFilterPlatform(e.target.value)}>
          <option value="">Facebook + Instagram</option>
          <option value="facebook">Facebook</option>
          <option value="instagram">Instagram</option>
        </select>
        <select style={input} value={filterSource} onChange={(e) => setFilterSource(e.target.value)}>
          <option value="">Ads + posts</option>
          <option value="ad">Ads</option>
          <option value="organic">Posts</option>
        </select>
        <select style={input} value={filterAd} onChange={(e) => setFilterAd(e.target.value)}>
          <option value="">All ads</option>
          {ads.map((a) => (
            <option key={a.adId} value={a.adId}>{a.adName || a.adId}</option>
          ))}
        </select>
        <select style={input} value={filterHidden} onChange={(e) => setFilterHidden(e.target.value)}>
          <option value="">Hidden + visible</option>
          <option value="true">Hidden only</option>
          <option value="false">Visible only</option>
        </select>
        <label style={{ ...input, display: "flex", alignItems: "center", gap: "6px", cursor: "pointer" }}>
          <input type="checkbox" checked={filterNeedsAction} onChange={(e) => setFilterNeedsAction(e.target.checked)} />
          Needs action only
        </label>
      </div>

      {loading && <div style={{ color: "#8a94aa", fontSize: "13px" }}>Loading…</div>}

      {!loading && comments.length === 0 && (
        <div style={{ ...card, padding: "24px", textAlign: "center", color: "#8a94aa", fontSize: "13px" }}>
          {canRead
            ? "No comments match these filters."
            : "No comments to show yet — this is a permissions gap, not confirmation of zero comments. See the banner above."}
        </div>
      )}

      {grouped.map(([key, list]) => {
        const head = list[0];
        return (
        <div key={key} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", fontSize: "12.5px", fontWeight: 700, color: "#4a5670" }}>
            <span style={{ color: PLATFORM_COLOR[head.platform] ?? "#4a5670" }}>{PLATFORM_LABEL[head.platform] ?? head.platform}</span>
            <span style={{ color: "#8a94aa", fontWeight: 600 }}>{head.source === "ad" ? "Ad" : "Post"}</span>
            <span>{head.postTitle || head.adName || "(no caption)"}</span>
          </div>
          {list.map((c) => {
            const cls = CLASS_COLOR[c.classification] ?? CLASS_COLOR[""];
            const busy = busyId === c.id;
            const canModerate = canModerateOn(c.platform);
            return (
              <div key={c.id} style={{ ...card, padding: "12px 14px", marginLeft: c.parentId ? "20px" : 0, opacity: c.status === "deleted" ? 0.5 : 1 }}>
                <div style={{ display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "8px", marginBottom: "6px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    {c.parentId && <span style={{ color: "#8a94aa", fontSize: "12px" }}>↳ reply</span>}
                    <span style={{ fontWeight: 700, fontSize: "13px", color: "#101a33" }}>{c.fromName}</span>
                    <span style={{ fontSize: "11px", color: "#8a94aa" }}>{timeAgo(c.createdTime)}</span>
                    <span style={{ fontSize: "11px", padding: "2px 8px", borderRadius: "20px", background: cls.bg, border: `1px solid ${cls.border}`, color: cls.text, fontWeight: 700 }}>
                      {c.classification || "unclassified"}
                    </span>
                    {c.isHidden && <span style={{ fontSize: "11px", color: "#b45309" }}>hidden</span>}
                    {c.intent && <span style={{ fontSize: "11px", color: "#4a5670" }}>{INTENT_LABEL[c.intent] ?? c.intent}</span>}
                    {c.attackType && <span style={{ fontSize: "11px", color: "#dc2f4a", fontWeight: 700 }}>{ATTACK_LABEL[c.attackType] ?? c.attackType}</span>}
                    {c.language && c.language !== "English" && <span style={{ fontSize: "11px", color: "#8a94aa" }}>{c.language}</span>}
                    {c.status === "replied" && (
                      <span style={{ fontSize: "11px", color: "#0f9960" }}>
                        {c.repliedBy === "auto" ? "auto-replied" : c.repliedBy === "meta" ? "replied on Meta" : "replied"}
                      </span>
                    )}
                    {c.status === "replying" && <span style={{ fontSize: "11px", color: "#b45309" }}>reply in progress</span>}
                    {c.status === "dismissed" && <span style={{ fontSize: "11px", color: "#8a94aa" }}>dismissed</span>}
                    {c.status === "deleted" && <span style={{ fontSize: "11px", color: "#dc2f4a" }}>deleted</span>}
                  </div>
                  <span style={{ display: "flex", gap: "10px", fontSize: "11px", color: "#8a94aa" }}>
                    <span>{c.likeCount} likes</span>
                    {c.permalink && (
                      <a href={c.permalink} target="_blank" rel="noreferrer" style={{ color: "#4a54e1", textDecoration: "none", fontWeight: 600 }}>
                        Open on {PLATFORM_LABEL[c.platform] ?? "Meta"}
                      </a>
                    )}
                  </span>
                </div>
                <div style={{ fontSize: "13.5px", color: "#374151", marginBottom: "8px", whiteSpace: "pre-wrap" }}>{c.message}</div>
                {c.message.trim() && c.language !== "English" && (
                  <div style={{ marginBottom: "8px" }}>
                    <button style={{ ...btnGhost, padding: "3px 10px", fontSize: "11.5px" }} disabled={translating === `comment:${c.id}`} onClick={() => toggleCommentEn(c)}>
                      {translating === `comment:${c.id}` ? "Translating…" : commentEn[c.id] !== undefined ? "Hide translation" : "Translate"}
                    </button>
                    {commentEn[c.id] !== undefined && (
                      <div style={{ marginTop: "6px", fontSize: "13px", color: "#101a33", padding: "8px 10px", borderRadius: "8px", background: "#f6f7fb", border: "1px solid #e6e9f1", whiteSpace: "pre-wrap" }}>
                        <span style={{ fontSize: "11px", fontWeight: 700, color: "#8a94aa", display: "block", marginBottom: "2px" }}>In English</span>
                        {commentEn[c.id]}
                      </div>
                    )}
                  </div>
                )}
                {c.classifiedReason && <div style={{ fontSize: "11px", color: "#8a94aa", marginBottom: "8px" }}>{c.classifiedReason}</div>}
                {c.replyText && c.status === "replied" && (
                  <div style={{ fontSize: "12.5px", color: "#4a5670", marginBottom: "8px", paddingLeft: "10px", borderLeft: "2px solid #e6e9f1", whiteSpace: "pre-wrap" }}>{c.replyText}</div>
                )}
                {c.autoBlocker && c.status === "new" && learning?.autoIntents.includes(c.intent) && (
                  <div style={{ fontSize: "11px", color: "#b45309", marginBottom: "6px" }}>Waiting for approval: {c.autoBlocker}</div>
                )}

                {(c.classification === "GOOD" || (c.classification === "NEGATIVE" && !!c.suggestedReply)) && c.intent !== "TAG" && c.status === "new" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {(() => {
                      const draft = editingReply[c.id] ?? c.suggestedReply;
                      const { en, stale } = draftEnglish(c, draft);
                      const busyTr = translating === `reply:${c.id}`;
                      return (
                        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "8px" }}>
                          <textarea
                            style={{ ...input, minHeight: "70px", width: "100%", resize: "vertical" }}
                            value={draft}
                            onChange={(e) => setEditingReply((s) => ({ ...s, [c.id]: e.target.value }))}
                          />
                          <div style={{ fontSize: "13px", color: stale ? "#8a94aa" : "#101a33", padding: "8px 10px", borderRadius: "8px", background: "#f6f7fb", border: "1px solid #e6e9f1", whiteSpace: "pre-wrap", minHeight: "70px" }}>
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "6px", marginBottom: "2px" }}>
                              <span style={{ fontSize: "11px", fontWeight: 700, color: "#8a94aa" }}>Reply in English{stale && en ? " (before your edit)" : ""}</span>
                              {(stale || busyTr) && draft.trim() && (
                                <button style={{ ...btnGhost, padding: "2px 8px", fontSize: "11px" }} disabled={busyTr} onClick={() => translateDraft(c, draft)}>
                                  {busyTr ? "Translating…" : "Translate"}
                                </button>
                              )}
                            </div>
                            {en || (draft.trim() ? "Not translated yet." : "")}
                          </div>
                        </div>
                      );
                    })()}
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button style={btn("#25D366", "#062b16")} disabled={busy || !canModerate} onClick={() => doReply(c)}>
                        {busy ? "…" : "Approve & Send"}
                      </button>
                      <button style={btnGhost} disabled={busy} onClick={() => doDismiss(c)}>Dismiss</button>
                    </div>
                  </div>
                )}

                {(c.classification === "SPAM" || c.classification === "NEGATIVE") && c.status === "new" && (
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button style={btn("#b45309")} disabled={busy || !canModerate} onClick={() => doHide(c, true)}>
                      {busy ? "…" : "Hide (reversible)"}
                    </button>
                    <button style={btnGhost} disabled={busy} onClick={() => doDismiss(c)}>Dismiss</button>
                    <button style={{ ...btnGhost, color: "#dc2f4a", borderColor: "rgba(220,38,38,0.4)" }} disabled={busy} onClick={() => setConfirmDeleteId(c.id)}>
                      Delete…
                    </button>
                  </div>
                )}

                {c.isHidden && c.status !== "new" && (
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    <button style={btnGhost} disabled={busy || !canModerate} onClick={() => doHide(c, false)}>
                      {busy ? "…" : "Unhide"}
                    </button>
                    <button style={{ ...btnGhost, color: "#dc2f4a", borderColor: "rgba(220,38,38,0.4)" }} disabled={busy} onClick={() => setConfirmDeleteId(c.id)}>
                      Delete…
                    </button>
                  </div>
                )}

                {confirmDeleteId === c.id && (
                  <div style={{ marginTop: "8px", padding: "10px", borderRadius: "8px", background: "rgba(220,38,38,0.06)", border: "1px solid rgba(220,38,38,0.3)" }}>
                    <div style={{ fontSize: "12.5px", color: "#991b1b", fontWeight: 700, marginBottom: "6px" }}>
                      This permanently deletes the comment from Meta — cannot be undone. Hiding is reversible; this is not.
                    </div>
                    <div style={{ display: "flex", gap: "8px" }}>
                      <button style={btn("#dc2f4a")} disabled={busy || !canModerate} onClick={() => doDelete(c)}>
                        {busy ? "…" : "Yes, permanently delete"}
                      </button>
                      <button style={btnGhost} onClick={() => setConfirmDeleteId(null)}>Cancel</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
        );
      })}
    </div>
  );
}
