"use client";
import { useCallback, useEffect, useState } from "react";

// "Agent learning" panel shared by Social Comments and Instagram DMs: per
// reply type, how often the team sent the agent's draft unchanged, the
// admin's auto-reply switch, and the rules learned from the team's edits.
const card = { background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px" } as const;
const input = { background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "6px", padding: "7px 10px", color: "#101a33", fontSize: "13px", outline: "none" } as const;
const btnGhost = { padding: "6px 14px", borderRadius: "7px", border: "1px solid #d6dbe6", background: "#fff", color: "#4a5670", fontSize: "12px", fontWeight: 700, cursor: "pointer" } as const;

export const INTENT_LABEL: Record<string, string> = {
  GREETING: "Greeting",
  COMPLIMENT: "Compliment",
  PRODUCT_QUESTION: "Product question",
  SIZE_FIT: "Size / fit",
  PRICE_BUY: "Price / buy",
  TAG: "Tag only",
  ORDER_STATUS: "Order status",
  RETURN_REFUND: "Return / refund",
  COMPLAINT: "Complaint",
  OTHER: "Other",
};

interface Readiness { intent: string; reviewed: number; unchanged: number; minor: number; major: number; rate: number; ready: boolean; auto: boolean }
interface LearningResp {
  readiness: Readiness[];
  threshold: { samples: number; rate: number };
  guide: { rules: { id: string; text: string; count: number; source: "learned" | "owner" }[] };
  autoIntents: string[];
  counts: Record<string, number>;
}

export default function SocialLearning({ api, source, reloadKey, onAutoIntents }: { api: string; source: string; reloadKey: number; onAutoIntents?: (intents: string[]) => void }) {
  const [learning, setLearning] = useState<LearningResp | null>(null);
  const [newRule, setNewRule] = useState("");
  const loadLearning = useCallback(async () => {
    const r = await fetch(api).then((res) => res.json());
    if (r.readiness) {
      setLearning(r);
      onAutoIntents?.(r.autoIntents);
    }
  }, [api, onAutoIntents]);
  const patchLearning = useCallback(async (body: Record<string, unknown>) => {
    const r = await fetch(api, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((res) => res.json());
    if (!r.ok) alert(r.error ?? "Could not save");
    await loadLearning();
  }, [api, loadLearning]);
  useEffect(() => {
    loadLearning();
  }, [loadLearning, reloadKey]);

  if (!learning) return null;
  return (
    <div style={{ ...card, padding: "14px 16px", display: "flex", flexDirection: "column", gap: "10px" }}>
      <div style={{ fontWeight: 700, fontSize: "13px", color: "#101a33" }}>Agent learning</div>
      <div style={{ fontSize: "12px", color: "#4a5670" }}>
        The agent learns from every reply you send ({source}). A reply type is ready when at least {learning.threshold.samples} of
        your replies went out unchanged or with small edits {Math.round(learning.threshold.rate * 100)}% of the time. Switch auto-reply on per type when you are happy.
        Every auto-reply also passes a fact check and the safety checks first.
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
  );
}
