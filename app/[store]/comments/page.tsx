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

interface AdComment {
  id: string;
  postId: string;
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
  status: string;
}
interface AdRef { adId: string; adName: string; postId: string }
interface ScopeStatus { ok: boolean; read: boolean; manage: boolean; error?: string; checkedAt: string }
interface StatusResp {
  scope: ScopeStatus;
  canRead: boolean;
  canModerate: boolean;
  counts: { total: number; needsAction: number; spam: number; negative: number; hidden: number };
  lastSyncedAt: string | null;
}
interface SettingsResp { autoReplyGood: boolean; autoHideSpam: boolean }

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

export default function CommentsPage() {
  const [status, setStatus] = useState<StatusResp | null>(null);
  const [settings, setSettings] = useState<SettingsResp | null>(null);
  const [comments, setComments] = useState<AdComment[]>([]);
  const [ads, setAds] = useState<AdRef[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);
  const [filterClass, setFilterClass] = useState("");
  const [filterAd, setFilterAd] = useState("");
  const [filterHidden, setFilterHidden] = useState("");
  const [filterNeedsAction, setFilterNeedsAction] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editingReply, setEditingReply] = useState<Record<string, string>>({});

  const loadStatus = useCallback(async (force = false) => {
    const r = await fetch(`/api/ad-comments/status${force ? "?force=true" : ""}`).then((res) => res.json());
    setStatus(r);
  }, []);

  const loadSettings = useCallback(async () => {
    const r = await fetch("/api/ad-comments/settings").then((res) => res.json());
    setSettings(r);
  }, []);

  const loadComments = useCallback(async () => {
    const qs = new URLSearchParams();
    if (filterClass) qs.set("classification", filterClass);
    if (filterAd) qs.set("adId", filterAd);
    if (filterHidden) qs.set("hidden", filterHidden);
    if (filterNeedsAction) qs.set("needsAction", "true");
    const r = await fetch(`/api/ad-comments?${qs.toString()}`).then((res) => res.json());
    setComments(r.comments ?? []);
    setAds(r.ads ?? []);
  }, [filterClass, filterAd, filterHidden, filterNeedsAction]);

  useEffect(() => {
    setLoading(true);
    Promise.all([loadStatus(), loadSettings(), loadComments()]).finally(() => setLoading(false));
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
      if (r.ok) {
        setSyncMsg(`Synced — ${r.postsSeen ?? 0} posts, ${r.commentsSeen ?? 0} comments, ${r.newComments ?? 0} new, ${r.classified ?? 0} classified.`);
      } else if (r.reason === "permission_pending") {
        setSyncMsg("Still pending Meta permission approval — no comments could be read.");
      } else {
        setSyncMsg(`Sync failed: ${r.error ?? r.reason ?? "unknown error"}`);
      }
      await Promise.all([loadStatus(true), loadComments()]);
    } finally {
      setSyncing(false);
    }
  }, [loadStatus, loadComments]);

  const toggleSetting = useCallback(async (key: "autoReplyGood" | "autoHideSpam", value: boolean) => {
    setSettings((s) => (s ? { ...s, [key]: value } : s));
    const r = await fetch("/api/ad-comments/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ [key]: value }),
    }).then((res) => res.json());
    setSettings(r);
  }, []);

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

  const doReply = async (c: AdComment) => {
    const message = (editingReply[c.id] ?? c.suggestedReply).trim();
    if (!message) return;
    const r = await act(c.id, "reply", { message });
    if (r.ok) await loadComments();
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

  const grouped = useMemo(() => {
    const byAd = new Map<string, AdComment[]>();
    for (const c of comments) {
      const key = c.adName || c.adId || "(unknown ad)";
      if (!byAd.has(key)) byAd.set(key, []);
      byAd.get(key)!.push(c);
    }
    return [...byAd.entries()];
  }, [comments]);

  const canModerate = !!status?.canModerate;
  const canRead = !!status?.canRead;

  return (
    <div style={{ maxWidth: "980px", margin: "0 auto", padding: "16px", display: "flex", flexDirection: "column", gap: "16px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "10px" }}>
        <h1 style={{ fontSize: "20px", fontWeight: 800, color: "#101a33", margin: 0 }}>Ad Comments</h1>
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          {status && (
            <span
              style={{
                fontSize: "11px", fontWeight: 700, padding: "4px 10px", borderRadius: "20px",
                background: canModerate ? "rgba(15, 153, 96,0.12)" : "rgba(245,158,11,0.12)",
                color: canModerate ? "#0f9960" : "#b45309",
                border: `1px solid ${canModerate ? "rgba(15, 153, 96,0.3)" : "rgba(245,158,11,0.3)"}`,
              }}
            >
              ● {canModerate ? "Live" : canRead ? "Read-only (moderate pending)" : "Pending Meta approval"}
            </span>
          )}
          <button style={btn("#25D366", "#062b16")} disabled={syncing} onClick={runSync}>
            {syncing ? "Syncing…" : "Sync now"}
          </button>
        </div>
      </div>

      {!loading && status && !canRead && (
        <div style={{ ...card, border: "1px solid rgba(245,158,11,0.4)", background: "rgba(245,158,11,0.08)", padding: "14px 16px" }}>
          <div style={{ fontWeight: 700, color: "#92400e", fontSize: "13px", marginBottom: "4px" }}>
            Comment moderation is pending Meta permission approval (pages_read_user_content + pages_manage_engagement).
          </div>
          <div style={{ fontSize: "12.5px", color: "#78450f" }}>
            Once approved, comments will appear here automatically — no rebuild needed.
            {status.scope.error ? ` (${status.scope.error})` : ""} Checked {timeAgo(status.scope.checkedAt)}.
          </div>
        </div>
      )}
      {!loading && status && canRead && !canModerate && (
        <div style={{ ...card, border: "1px solid rgba(37,99,235,0.3)", background: "rgba(37,99,235,0.06)", padding: "14px 16px", fontSize: "12.5px", color: "#1e40af" }}>
          Comments can be read, but reply/hide/delete are still pending <b>pages_manage_engagement</b> approval — actions will fail honestly until then.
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
          {status.lastSyncedAt && <span>Last synced: {timeAgo(status.lastSyncedAt)}</span>}
        </div>
      )}

      <div style={{ ...card, padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px" }}>
        <div style={{ fontWeight: 700, fontSize: "13px", color: "#101a33" }}>Auto-modes (default OFF — suggest + approve until enabled)</div>
        <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12.5px", color: "#374151" }}>
          <input type="checkbox" checked={!!settings?.autoReplyGood} onChange={(e) => toggleSetting("autoReplyGood", e.target.checked)} />
          Auto-reply to GOOD comments with the suggested reply
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12.5px", color: "#374151" }}>
          <input type="checkbox" checked={!!settings?.autoHideSpam} onChange={(e) => toggleSetting("autoHideSpam", e.target.checked)} />
          Auto-hide obvious SPAM comments (hide only — auto-delete never happens)
        </label>
      </div>

      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
        <select style={input} value={filterClass} onChange={(e) => setFilterClass(e.target.value)}>
          <option value="">All classifications</option>
          <option value="GOOD">Good</option>
          <option value="SPAM">Spam</option>
          <option value="NEGATIVE">Negative</option>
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

      {grouped.map(([adName, list]) => (
        <div key={adName} style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ fontSize: "12px", fontWeight: 700, color: "#8a94aa", textTransform: "uppercase", letterSpacing: "0.4px" }}>{adName}</div>
          {list.map((c) => {
            const cls = CLASS_COLOR[c.classification] ?? CLASS_COLOR[""];
            const busy = busyId === c.id;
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
                    {c.status === "replied" && <span style={{ fontSize: "11px", color: "#0f9960" }}>replied ✓</span>}
                    {c.status === "dismissed" && <span style={{ fontSize: "11px", color: "#8a94aa" }}>dismissed</span>}
                    {c.status === "deleted" && <span style={{ fontSize: "11px", color: "#dc2f4a" }}>deleted</span>}
                  </div>
                  <span style={{ fontSize: "11px", color: "#8a94aa" }}>👍 {c.likeCount}</span>
                </div>
                <div style={{ fontSize: "13.5px", color: "#374151", marginBottom: "8px", whiteSpace: "pre-wrap" }}>{c.message}</div>
                {c.classifiedReason && <div style={{ fontSize: "11px", color: "#8a94aa", marginBottom: "8px" }}>{c.classifiedReason}</div>}

                {c.classification === "GOOD" && c.status === "new" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    <textarea
                      style={{ ...input, minHeight: "50px", width: "100%", resize: "vertical" }}
                      value={editingReply[c.id] ?? c.suggestedReply}
                      onChange={(e) => setEditingReply((s) => ({ ...s, [c.id]: e.target.value }))}
                    />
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
      ))}
    </div>
  );
}
