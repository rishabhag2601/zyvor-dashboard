"use client";
import { useState, useEffect, useMemo, useCallback } from "react";
import {
  LineChart, Line, Bar, ComposedChart, XAxis, YAxis, CartesianGrid,
  Tooltip, Legend, ResponsiveContainer, ReferenceLine,
} from "recharts";
import { inr, inrK, pct, fmtDate, todayIST } from "@/lib/format";
import { GST_RATE } from "@/lib/constants";
import DateRangePicker from "@/app/components/DateRangePicker";
import type { MetaDailyInsight } from "@/lib/meta";
import type { DailyRow } from "@/lib/data";
import type { AdvisorAnalysis, AdHealthEntry } from "@/lib/metaAdvisor";
import StatTile from "@/app/components/StatTile";
import XConversionsPanel from "@/app/components/XConversionsPanel";
import { useParams } from "next/navigation";
import { storeHas } from "@/lib/storeFeatures";

function cppColor(cpp: number): string {
  if (cpp <= 0) return "#8a94aa";
  if (cpp < 500) return "#0f9960";
  if (cpp <= 600) return "#b45309";
  return "#dc2f4a";
}

function roasColor(roas: number): string {
  if (roas >= 4) return "#0f9960";
  if (roas >= 3) return "#b45309";
  return "#dc2f4a";
}

const HEALTH_CONFIG = {
  excellent: { label: "Excellent", color: "#0f9960", bg: "rgba(15, 153, 96,0.12)", border: "rgba(15, 153, 96,0.3)", dot: "●" },
  good:      { label: "Good",      color: "#4a54e1", bg: "rgba(74, 84, 225,0.12)", border: "rgba(74, 84, 225,0.3)", dot: "●" },
  warning:   { label: "Warning",   color: "#b45309", bg: "rgba(245,158,11,0.12)", border: "rgba(245,158,11,0.3)", dot: "●" },
  critical:  { label: "Critical",  color: "#dc2f4a", bg: "rgba(220, 47, 74,0.12)",  border: "rgba(220, 47, 74,0.3)",  dot: "●" },
};

function HealthBadge({ health }: { health: AdHealthEntry["health"] }) {
  const cfg = HEALTH_CONFIG[health] ?? HEALTH_CONFIG.good;
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: "5px",
      background: cfg.bg, border: `1px solid ${cfg.border}`,
      borderRadius: "20px", padding: "3px 10px",
      fontSize: "11px", fontWeight: 700, color: cfg.color,
    }}>
      {cfg.dot} {cfg.label}
    </span>
  );
}

function ScoreBar({ score, health }: { score: number; health: AdHealthEntry["health"] }) {
  const cfg = HEALTH_CONFIG[health] ?? HEALTH_CONFIG.good;
  return (
    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
      <div style={{ flex: 1, height: "5px", background: "#e6e9f1", borderRadius: "3px", overflow: "hidden" }}>
        <div style={{ height: "100%", width: `${score}%`, background: cfg.color, borderRadius: "3px", transition: "width 0.6s ease" }} />
      </div>
      <span style={{ fontSize: "11px", color: cfg.color, fontWeight: 700, minWidth: "28px" }}>{score}</span>
    </div>
  );
}

function KPICard(props: { label: string; value: string; sub?: string; accent: string }) {
  return <StatTile {...props} />;
}

function Section({ title, sub, children, headerRight }: { title: string; sub?: string; children: React.ReactNode; headerRight?: React.ReactNode }) {
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", overflow: "hidden" }}>
      <div style={{ padding: "14px 18px", borderBottom: "1px solid #e6e9f1", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <div style={{ fontSize: "14px", fontWeight: 600, color: "#101a33" }}>{title}</div>
          {sub && <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>{sub}</div>}
        </div>
        {headerRight}
      </div>
      {children}
    </div>
  );
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { color: string; name: string; value: number }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div style={{ background: "#ffffff", border: "1px solid #e6e9f1", borderRadius: "12px", padding: "10px 14px", fontSize: "12px", boxShadow: "0 8px 24px rgba(16,26,51,0.12)", minWidth: "150px" }}>
      <p style={{ color: "#101a33", marginBottom: "6px", fontWeight: 700 }}>{label}</p>
      {payload.map((p, i) => (
        <p key={i} style={{ display: "flex", alignItems: "center", gap: "8px", color: "#4a5670", margin: "3px 0" }}>
          <span style={{ width: "8px", height: "8px", borderRadius: "2px", background: p.color, flexShrink: 0 }} />
          <span style={{ flex: 1 }}>{p.name}</span>
          <strong style={{ color: "#101a33" }}>{p.name === "CTR" ? pct(p.value) : p.name.includes("ROAS") ? `${p.value.toFixed(2)}x` : inr(p.value)}</strong>
        </p>
      ))}
    </div>
  );
}

function AdHealthSection() {
  const today = todayIST();
  const [selectedDate, setSelectedDate] = useState(today);
  const [analysis, setAnalysis] = useState<AdvisorAnalysis | null>(null);
  const [logExists, setLogExists] = useState(false);
  const [loading, setLoading] = useState(true);
  const [analyzing, setAnalyzing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadAnalysis = useCallback(async (force = false, date?: string) => {
    const d = date ?? selectedDate;
    setAnalyzing(force);
    if (!force) setLoading(true);
    setErr(null);
    try {
      const res = await fetch(force ? "/api/meta/advisor" : `/api/meta/advisor?date=${d}`, {
        method: force ? "POST" : "GET",
        headers: force ? { "Content-Type": "application/json" } : {},
        body: force ? JSON.stringify({ force: true, date: d }) : undefined,
      });
      const data = await res.json();
      if (data.analysis) {
        setAnalysis(data.analysis);
        setLogExists(data.logExists ?? false);
      } else setErr(data.message ?? "No Meta data in DB for this date");
    } catch {
      setErr("Failed to load analysis");
    } finally {
      setLoading(false);
      setAnalyzing(false);
    }
  }, [selectedDate]);

  useEffect(() => { loadAnalysis(false, selectedDate); }, [selectedDate]);

  const overallCfg = analysis ? HEALTH_CONFIG[analysis.overall_health] : null;

  return (
    <Section
      title="Ad Health & AI Analysis"
      sub="Per-ad analysis for a specific date — fetched from Meta, saved to DB, analysed by Claude"
      headerRight={
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          {/* Date picker */}
          <input
            type="date"
            value={selectedDate}
            min="2026-06-30"
            max={today}
            onChange={(e) => { if (e.target.value) setSelectedDate(e.target.value); }}
            style={{
              background: "#f7f8fc", border: "1px solid #d6dbe6", borderRadius: "7px",
              padding: "5px 10px", color: "#101a33", fontSize: "12px", cursor: "pointer",
            }}
          />
          {logExists && (
            <span style={{ fontSize: "11px", color: "#0f9960", fontWeight: 600 }}>✓ Log saved</span>
          )}
          {analysis && overallCfg && (
            <span style={{ fontSize: "12px", color: overallCfg.color, fontWeight: 600 }}>
              {overallCfg.dot} Overall: {overallCfg.label}
            </span>
          )}
          <button
            onClick={() => loadAnalysis(true, selectedDate)}
            disabled={analyzing}
            style={{
              background: analyzing ? "#e6e9f1" : "rgba(74, 84, 225,0.15)",
              border: "1px solid rgba(74, 84, 225,0.4)",
              borderRadius: "8px", padding: "5px 12px",
              color: analyzing ? "#8a94aa" : "#4a54e1",
              fontSize: "11px", fontWeight: 600, cursor: analyzing ? "not-allowed" : "pointer",
            }}
          >
            {analyzing ? "Analysing…" : "↺ Re-analyse"}
          </button>
        </div>
      }
    >
      {loading ? (
        <div style={{ padding: "32px", textAlign: "center", color: "#8a94aa", fontSize: "13px" }}>
          Fetching AI analysis for {selectedDate}…
        </div>
      ) : err ? (
        <div style={{ padding: "20px" }}>
          <span style={{ color: "#b45309", fontSize: "13px" }}>⚠ {err}</span>
          <div style={{ fontSize: "12px", color: "#8a94aa", marginTop: "6px" }}>
            Meta data for {selectedDate} must be synced first (nightly cron runs at midnight IST, or sync manually).
          </div>
        </div>
      ) : analysis ? (
        <div>
          {/* Per-ad health table */}
          <div style={{ overflowX: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["Ad Name", "Campaign → Ad Set", "Brand", "Health", "Score", "Spend", "CTR", "CPM", "CPC", "CPP", "Purchases"].map((h) => (
                    <th key={h} style={{ textAlign: "left", padding: "10px 14px", fontSize: "11px", fontWeight: 600, letterSpacing: "0.05em", textTransform: "uppercase", color: "#8a94aa", borderBottom: "1px solid #e6e9f1", whiteSpace: "nowrap" }}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {analysis.ads.map((ad) => (
                  <tr key={ad.id} style={{ borderBottom: "1px solid #e6e9f1" }}>
                    <td style={{ padding: "12px 14px" }}>
                      <div style={{ fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{ad.name}</div>
                      {(ad as any).health_reason && (
                        <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "3px" }}>{(ad as any).health_reason}</div>
                      )}
                    </td>
                    <td style={{ padding: "12px 14px" }}>
                      <div style={{ fontSize: "12px", color: "#8a94aa" }}>{ad.campaignName}</div>
                      {ad.adSetName && (
                        <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "2px" }}>↳ {ad.adSetName}</div>
                      )}
                    </td>
                    <td style={{ padding: "12px 14px" }}>
                      <span style={{ fontSize: "11px", fontWeight: 600, color: ad.brand === "towish" ? "#4a54e1" : "#b45309", background: ad.brand === "towish" ? "rgba(74, 84, 225,0.1)" : "rgba(245,158,11,0.1)", border: `1px solid ${ad.brand === "towish" ? "rgba(74, 84, 225,0.3)" : "rgba(245,158,11,0.3)"}`, borderRadius: "12px", padding: "2px 8px" }}>
                        {ad.brand === "towish" ? "Towish" : "Shukham"}
                      </span>
                    </td>
                    <td style={{ padding: "12px 14px" }}><HealthBadge health={ad.health} /></td>
                    <td style={{ padding: "10px 14px 10px", minWidth: "100px" }}>
                      <ScoreBar score={ad.score} health={ad.health} />
                    </td>
                    <td style={{ padding: "12px 14px", fontSize: "13px", fontWeight: 600, color: "#b45309" }}>{inr(ad.spend)}</td>
                    <td style={{ padding: "12px 14px", fontSize: "13px", color: ad.ctr >= 4 ? "#0f9960" : ad.ctr >= 2 ? "#4a5670" : "#dc2f4a" }}>{ad.ctr.toFixed(2)}%</td>
                    <td style={{ padding: "12px 14px", fontSize: "13px", color: ad.cpm < 250 ? "#0f9960" : ad.cpm < 500 ? "#4a5670" : "#dc2f4a" }}>{inr(ad.cpm)}</td>
                    <td style={{ padding: "12px 14px", fontSize: "13px", color: ad.cpc < 10 ? "#0f9960" : ad.cpc < 20 ? "#4a5670" : "#dc2f4a" }}>{inr(ad.cpc)}</td>
                    <td style={{ padding: "12px 14px", fontSize: "13px", fontWeight: 600, color: cppColor(ad.cpp) }}>{ad.cpp > 0 ? inr(ad.cpp) : "—"}</td>
                    <td style={{ padding: "12px 14px", fontSize: "13px", color: "#101a33", fontWeight: 600 }}>{ad.purchases}</td>
                  </tr>
                ))}
                {analysis.ads.length === 0 && (
                  <tr><td colSpan={10} style={{ padding: "20px 14px", color: "#8a94aa", fontSize: "13px" }}>No campaign data yet</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {/* AI Analysis box */}
          <div style={{ margin: "0", borderTop: "1px solid #e6e9f1", padding: "20px" }}>
            {/* Summary */}
            <div style={{ background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "10px", padding: "16px 18px", marginBottom: "16px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#8a94aa", marginBottom: "8px" }}>AI Summary</div>
              <p style={{ fontSize: "13px", color: "#8a94aa", lineHeight: 1.6, margin: 0 }}>{analysis.summary}</p>
              <div style={{ fontSize: "11px", color: "#8a94aa", marginTop: "8px" }}>
                Generated {new Date(analysis.generatedAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })} · Thread-aware analysis
              </div>
            </div>

            <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px", marginBottom: "16px" }}>
              {/* What's working */}
              <div style={{ background: "rgba(15, 153, 96,0.05)", border: "1px solid rgba(15, 153, 96,0.2)", borderRadius: "10px", padding: "14px 16px" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#0f9960", marginBottom: "10px" }}>
                  ✓ What&apos;s Working
                </div>
                {analysis.positives.length === 0 ? (
                  <p style={{ fontSize: "12px", color: "#8a94aa", margin: 0 }}>Not enough data yet</p>
                ) : (
                  <ul style={{ margin: 0, padding: "0 0 0 16px" }}>
                    {analysis.positives.map((p, i) => (
                      <li key={i} style={{ fontSize: "12px", color: "#8a94aa", lineHeight: 1.6, marginBottom: "4px" }}>{p}</li>
                    ))}
                  </ul>
                )}
              </div>

              {/* What needs attention */}
              <div style={{ background: "rgba(220, 47, 74,0.05)", border: "1px solid rgba(220, 47, 74,0.2)", borderRadius: "10px", padding: "14px 16px" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#dc2f4a", marginBottom: "10px" }}>
                  ⚠ Needs Attention
                </div>
                {analysis.negatives.length === 0 ? (
                  <p style={{ fontSize: "12px", color: "#8a94aa", margin: 0 }}>All clear</p>
                ) : (
                  <ul style={{ margin: 0, padding: "0 0 0 16px" }}>
                    {analysis.negatives.map((n, i) => (
                      <li key={i} style={{ fontSize: "12px", color: "#8a94aa", lineHeight: 1.6, marginBottom: "4px" }}>{n}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            {/* Action items */}
            <div style={{ background: "rgba(74, 84, 225,0.05)", border: "1px solid rgba(74, 84, 225,0.2)", borderRadius: "10px", padding: "14px 16px", marginBottom: "12px" }}>
              <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#4a54e1", marginBottom: "10px" }}>
                → Action Items
              </div>
              {analysis.actions.length === 0 ? (
                <p style={{ fontSize: "12px", color: "#8a94aa", margin: 0 }}>No actions needed</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {analysis.actions.map((a, i) => {
                    const priority = a.match(/\b(P1|P2|P3)\b/)?.[1];
                    const priorityColor = priority === "P1" ? "#dc2f4a" : priority === "P2" ? "#b45309" : "#4a54e1";
                    return (
                      <div key={i} style={{ display: "flex", gap: "10px", alignItems: "flex-start" }}>
                        {priority && (
                          <span style={{ fontSize: "10px", fontWeight: 700, color: priorityColor, background: `${priorityColor}1a`, border: `1px solid ${priorityColor}44`, borderRadius: "4px", padding: "1px 5px", whiteSpace: "nowrap", marginTop: "2px" }}>
                            {priority}
                          </span>
                        )}
                        <span style={{ fontSize: "12px", color: "#8a94aa", lineHeight: 1.6 }}>{a.replace(/\b(P1|P2|P3)\b:?\s*/g, "")}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Scaling suggestions */}
            {analysis.scaling_suggestions.length > 0 && (
              <div style={{ background: "rgba(245,158,11,0.05)", border: "1px solid rgba(245,158,11,0.2)", borderRadius: "10px", padding: "14px 16px" }}>
                <div style={{ fontSize: "11px", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", color: "#b45309", marginBottom: "10px" }}>
                  ⬆ Scaling Suggestions
                </div>
                <ul style={{ margin: 0, padding: "0 0 0 16px" }}>
                  {analysis.scaling_suggestions.map((s, i) => (
                    <li key={i} style={{ fontSize: "12px", color: "#8a94aa", lineHeight: 1.6, marginBottom: "4px" }}>{s}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </Section>
  );
}

const PLATFORM_LABELS: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  audience_network: "Audience Network",
  messenger: "Messenger",
};

const PLATFORM_COLORS: Record<string, string> = {
  facebook: "#4a54e1",
  instagram: "#b45309",
  audience_network: "#2563eb",
  messenger: "#0f9960",
};

interface PlatformInsight {
  platform: string; spend: number; impressions: number; clicks: number; purchases: number; ctr: number; cpm: number;
}

function PlatformSplitSection({ startDate, endDate }: { startDate: string; endDate: string }) {
  const [platforms, setPlatforms] = useState<PlatformInsight[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    fetch(`/api/meta/platforms?since=${startDate}&until=${endDate}`)
      .then((r) => r.json())
      .then((d) => { setPlatforms(d.platforms ?? []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [startDate, endDate]);

  const totalSpend = platforms.reduce((s, p) => s + p.spend, 0);
  const totalPurchases = platforms.reduce((s, p) => s + p.purchases, 0);
  const maxSpend = Math.max(1, ...platforms.map((p) => p.spend));

  return (
    <Section title="Sales by Platform" sub="Where purchases come from — Facebook vs Instagram vs other placements">
      {loading ? (
        <div style={{ padding: "20px 16px", color: "#8a94aa", fontSize: "13px" }}>Loading platform split…</div>
      ) : platforms.length === 0 ? (
        <div style={{ padding: "20px 16px" }}>
          <span style={{ color: "#8a94aa", fontSize: "13px" }}>No data in range</span>
          <div style={{ fontSize: "12px", color: "#8a94aa", marginTop: "6px" }}>
            Platform breakdown requires a fresh sync — click ↻ Sync Meta.
          </div>
        </div>
      ) : (
        <div style={{ padding: "4px 0" }}>
          {platforms.map((p) => {
            const color = PLATFORM_COLORS[p.platform] ?? "#4a5670";
            return (
              <div key={p.platform} style={{ padding: "12px 18px", borderBottom: "1px solid #e6e9f1" }}>
                <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "6px" }}>
                  <span style={{ fontSize: "13px", fontWeight: 600, color: "#101a33" }}>{PLATFORM_LABELS[p.platform] ?? p.platform}</span>
                  <div style={{ textAlign: "right" }}>
                    <span style={{ fontSize: "13px", fontWeight: 700, color }}>{inrK(p.spend)}</span>
                    <span style={{ fontSize: "12px", color: "#4a5670", marginLeft: "8px" }}>{p.purchases} purchases · {pct(p.ctr)} CTR</span>
                  </div>
                </div>
                <div style={{ height: "6px", background: "#e6e9f1", borderRadius: "3px", overflow: "hidden" }}>
                  <div style={{ height: "100%", width: `${(p.spend / maxSpend) * 100}%`, background: color, borderRadius: "3px" }} />
                </div>
              </div>
            );
          })}
          {totalSpend > 0 && (
            <div style={{ padding: "10px 18px", fontSize: "11px", color: "#8a94aa" }}>
              Total: {inrK(totalSpend)} spend · {totalPurchases} purchases across {platforms.length} platform{platforms.length > 1 ? "s" : ""}
            </div>
          )}
        </div>
      )}
    </Section>
  );
}

function ctrColor(ctr: number): string {
  if (ctr >= 4) return "#0f9960";
  if (ctr >= 2) return "#4a5670";
  return "#dc2f4a";
}

const CREATIVE_TYPE_LABELS: Record<string, string> = { video: "Video", image: "Image", other: "Other", unknown: "Unlinked" };
const CREATIVE_TYPE_COLORS: Record<string, string> = { video: "#4a54e1", image: "#2563eb", other: "#b45309", unknown: "#8a94aa" };

interface CreativeSummary { objectType: string; spend: number; purchases: number; ctr: number; cpp: number; adCount: number }
interface CreativeAd {
  adId: string; adName: string; objectType: string; thumbnailUrl: string; videoId: string;
  spend: number; impressions: number; ctr: number; purchases: number; cpp: number;
}

function CreativePerformanceSection({ startDate, endDate }: { startDate: string; endDate: string }) {
  const [summary, setSummary] = useState<CreativeSummary[]>([]);
  const [topAds, setTopAds] = useState<CreativeAd[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoading(true);
    return fetch(`/api/meta/creatives?since=${startDate}&until=${endDate}`)
      .then((r) => r.json())
      .then((d) => { setSummary(d.summary ?? []); setTopAds(d.topAds ?? []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [startDate, endDate]);

  useEffect(() => { load(); }, [load]);

  const handleSyncCreatives = useCallback(async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await fetch("/api/sync/meta-creatives");
      const data = await res.json();
      if (!res.ok) {
        setSyncMsg(data.error ?? "Sync failed");
      } else {
        setSyncMsg(`Synced ${data.synced} creatives`);
        await load();
      }
    } catch {
      setSyncMsg("Network error");
    } finally {
      setSyncing(false);
      setTimeout(() => setSyncMsg(null), 5000);
    }
  }, [load]);

  const hasCreativeData = topAds.some((a) => a.objectType !== "unknown");

  return (
    <Section
      title="Creative Performance — Video vs Image"
      sub="Which ad creatives are actually driving sales"
      headerRight={
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          {syncMsg && (
            <span style={{ fontSize: "12px", color: syncMsg.includes("failed") || syncMsg.includes("error") ? "#dc2f4a" : "#0f9960" }}>
              {syncMsg}
            </span>
          )}
          <button
            onClick={handleSyncCreatives}
            disabled={syncing}
            style={{
              background: syncing ? "#e6e9f1" : "rgba(74, 84, 225,0.15)",
              border: "1px solid rgba(74, 84, 225,0.4)",
              borderRadius: "8px", padding: "5px 12px",
              color: syncing ? "#8a94aa" : "#4a54e1",
              fontSize: "11px", fontWeight: 600, cursor: syncing ? "not-allowed" : "pointer",
            }}
          >
            {syncing ? "Syncing…" : "↻ Sync Creatives"}
          </button>
        </div>
      }
    >
      {loading ? (
        <div style={{ padding: "32px", textAlign: "center", color: "#8a94aa", fontSize: "13px" }}>
          Loading creative performance…
        </div>
      ) : !hasCreativeData ? (
        <div style={{ padding: "32px", textAlign: "center" }}>
          <span style={{ color: "#b45309", fontSize: "13px" }}>⚠ No creative data synced yet</span>
          <div style={{ fontSize: "12px", color: "#8a94aa", marginTop: "6px" }}>
            Click ↻ Sync Creatives to fetch ad thumbnails and creative types from Meta (separate, manual sync — creatives don&apos;t change daily).
          </div>
        </div>
      ) : (
        <div style={{ padding: "16px" }}>
          <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: `repeat(${Math.max(1, summary.length)}, 1fr)`, gap: "12px", marginBottom: "20px" }}>
            {summary.map((s) => (
              <KPICard
                key={s.objectType}
                label={`${CREATIVE_TYPE_LABELS[s.objectType] ?? s.objectType} Ads`}
                value={`${s.purchases} sales`}
                sub={`${inrK(s.spend)} spend · ${pct(s.ctr)} CTR · ${s.adCount} ad${s.adCount > 1 ? "s" : ""}`}
                accent={CREATIVE_TYPE_COLORS[s.objectType] ?? "#4a5670"}
              />
            ))}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: "14px" }}>
            {topAds.map((ad) => (
              <div key={ad.adId} style={{ background: "#f7f8fc", border: "1px solid #e6e9f1", borderRadius: "10px", overflow: "hidden" }}>
                {ad.thumbnailUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={ad.thumbnailUrl} alt={ad.adName} style={{ width: "100%", height: "120px", objectFit: "cover", display: "block" }} />
                ) : (
                  <div style={{ width: "100%", height: "120px", background: "#e6e9f1", display: "flex", alignItems: "center", justifyContent: "center", color: "#8a94aa", fontSize: "11px" }}>
                    No thumbnail
                  </div>
                )}
                <div style={{ padding: "10px 12px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px", gap: "6px" }}>
                    <span style={{ fontSize: "12px", fontWeight: 600, color: "#101a33", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{ad.adName}</span>
                    <span style={{
                      fontSize: "10px", fontWeight: 700, whiteSpace: "nowrap",
                      color: CREATIVE_TYPE_COLORS[ad.objectType] ?? "#4a5670",
                      background: `${CREATIVE_TYPE_COLORS[ad.objectType] ?? "#4a5670"}1a`,
                      border: `1px solid ${CREATIVE_TYPE_COLORS[ad.objectType] ?? "#4a5670"}44`,
                      borderRadius: "10px", padding: "1px 7px",
                    }}>
                      {CREATIVE_TYPE_LABELS[ad.objectType] ?? ad.objectType}
                    </span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "#4a5670" }}>
                    <span>{inr(ad.spend)} spend</span>
                    <span style={{ color: ctrColor(ad.ctr) }}>{ad.ctr.toFixed(2)}% CTR</span>
                  </div>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "#4a5670", marginTop: "3px" }}>
                    <span style={{ color: "#101a33", fontWeight: 600 }}>{ad.purchases} sales</span>
                    <span style={{ color: cppColor(ad.cpp) }}>{ad.cpp > 0 ? `${inr(ad.cpp)} CPP` : "—"}</span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}

export default function MetaPage() {
  const params = useParams<{ store: string }>();
  const [insights, setInsights] = useState<MetaDailyInsight[]>([]);
  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [syncMsg, setSyncMsg] = useState<string | null>(null);

  const today = todayIST();
  const [startDate, setStartDate] = useState(today.slice(0, 7) + "-01");
  const [endDate, setEndDate] = useState(today);
  const handleRangeChange = useCallback((s: string, e: string) => {
    setStartDate(s);
    setEndDate(e);
  }, []);

  const loadData = useCallback(() => {
    return fetch("/api/meta/insights?days=365").then((r) => r.json()).then((ins) => {
      setInsights(ins.insights ?? []);
      setDaily(ins.daily ?? []);
      setLoading(false);
    });
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const handleSync = useCallback(async () => {
    setSyncing(true);
    setSyncMsg(null);
    try {
      const res = await fetch("/api/sync/meta");
      const data = await res.json();
      if (!res.ok) {
        // data.error is a generic "Sync failed" label — data.detail carries
        // the actual cause (e.g. Meta's own Graph API error message/code),
        // which is what actually pinpoints token/permission/account issues.
        // Previously only data.error was shown, silently swallowing it.
        setSyncMsg(data.detail ?? data.error ?? "Sync failed");
      } else if (data.synced === 0) {
        setSyncMsg("Already up to date");
      } else {
        const detail = (data.results ?? [])
          .map((r: { brand: string; synced: number }) => `${r.brand}: ${r.synced}d`)
          .join(", ");
        setSyncMsg(`Synced ${data.synced} rows (${detail})`);
        await loadData();
      }
    } catch {
      setSyncMsg("Network error");
    } finally {
      setSyncing(false);
      setTimeout(() => setSyncMsg(null), 5000);
    }
  }, [loadData]);

  const filteredInsights = useMemo(
    () => insights.filter((d) => d.date >= startDate && d.date <= endDate),
    [insights, startDate, endDate]
  );

  const filteredDaily = useMemo(
    () => daily.filter((d) => d.date >= startDate && d.date <= endDate),
    [daily, startDate, endDate]
  );

  const totalSpend = filteredInsights.reduce((s, d) => s + d.spend, 0);
  const totalImpressions = filteredInsights.reduce((s, d) => s + d.impressions, 0);
  const totalClicks = filteredInsights.reduce((s, d) => s + d.clicks, 0);
  const totalPurchases = filteredInsights.reduce((s, d) => s + d.purchases, 0);
  const avgCTR = totalImpressions > 0 ? (totalClicks / totalImpressions) * 100 : 0;
  const avgCPM = totalImpressions > 0 ? (totalSpend / totalImpressions) * 1000 : 0;

  const totalOrders = filteredDaily.reduce((s, d) => s + d.shopifyOrders, 0);
  const totalRevenueExGST = filteredDaily.reduce((s, d) => s + d.shopifyRevenue, 0) / (1 + GST_RATE);
  const realCPP = totalOrders > 0 ? totalSpend / totalOrders : 0;
  const realROAS = totalSpend > 0 ? totalRevenueExGST / totalSpend : 0;

  const chartData = filteredDaily.map((d) => ({
    label: fmtDate(d.date, { day: "2-digit", month: "short" }),
    spend: d.metaSpend,
    revenue: parseFloat((d.shopifyRevenue / (1 + GST_RATE)).toFixed(0)),
    roas: d.metaSpend > 0 ? parseFloat((d.shopifyRevenue / (1 + GST_RATE) / d.metaSpend).toFixed(2)) : 0,
    orders: d.shopifyOrders,
  }));

  const ctrData = filteredInsights.map((d) => ({
    label: fmtDate(d.date, { day: "2-digit", month: "short" }),
    ctr: parseFloat(d.ctr.toFixed(2)),
    cpp: totalOrders > 0 ? parseFloat((d.spend / Math.max(1, d.purchases)).toFixed(0)) : 0,
  }));

  const cpmData = filteredInsights.map((d) => ({
    label: fmtDate(d.date, { day: "2-digit", month: "short" }),
    cpm: d.impressions > 0 ? parseFloat(((d.spend / d.impressions) * 1000).toFixed(0)) : 0,
  }));

  const hasReachData = filteredInsights.some((d) => (d.reach ?? 0) > 0);
  const frequencyData = filteredInsights.map((d) => ({
    label: fmtDate(d.date, { day: "2-digit", month: "short" }),
    frequency: (d.reach ?? 0) > 0 ? parseFloat((d.impressions / (d.reach as number)).toFixed(2)) : 0,
  }));

  const chartInterval = Math.max(0, Math.floor(filteredDaily.length / 7));
  const rangeDateLabel = startDate === endDate ? startDate : `${startDate} → ${endDate}`;

  if (loading) {
    return <div style={{ padding: "40px 28px", color: "#8a94aa" }}>Loading Meta data…</div>;
  }

  return (
    <div style={{ padding: "28px 32px", maxWidth: "1400px", margin: "0 auto" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "24px", flexWrap: "wrap", gap: "12px" }}>
        <div>
          <h1 style={{ fontSize: "24px", fontWeight: 800, color: "#101a33", margin: 0 }}>Meta Ads Deep Dive</h1>
          <p style={{ fontSize: "12px", color: "#8a94aa", marginTop: "3px" }}>Towish · Shukham · {rangeDateLabel}</p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          {syncMsg && (
            <span style={{ fontSize: "12px", color: syncMsg.includes("failed") || syncMsg.includes("error") ? "#dc2f4a" : "#0f9960" }}>
              {syncMsg}
            </span>
          )}
          <button
            onClick={handleSync}
            disabled={syncing}
            style={{
              background: syncing ? "#e6e9f1" : "rgba(74, 84, 225,0.15)",
              border: "1px solid rgba(74, 84, 225,0.4)",
              borderRadius: "8px", padding: "7px 14px",
              color: syncing ? "#8a94aa" : "#4a54e1",
              fontSize: "12px", fontWeight: 600, cursor: syncing ? "not-allowed" : "pointer",
            }}
          >
            {syncing ? "Syncing…" : "↻ Sync Meta"}
          </button>
          <DateRangePicker defaultPreset="month" onChange={handleRangeChange} />
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
        {/* KPI row */}
        <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: "12px" }}>
          <KPICard label="Total Spend" value={inrK(totalSpend)} sub={rangeDateLabel} accent="#b45309" />
          <KPICard label="Impressions" value={totalImpressions.toLocaleString("en-IN")} sub="Total reach" accent="#4a54e1" />
          <KPICard label="Clicks" value={totalClicks.toLocaleString("en-IN")} sub={`CTR ${pct(avgCTR)}`} accent="#2563eb" />
          <KPICard label="Avg CPM" value={inrK(avgCPM)} sub="Cost/1000 imp" accent="#7c3aed" />
          <KPICard label="Real CPP" value={inrK(realCPP)} sub="Spend ÷ Shopify orders" accent={cppColor(realCPP)} />
          <KPICard label="Real ROAS" value={`${realROAS.toFixed(2)}x`} sub="Shopify rev ÷ spend" accent={roasColor(realROAS)} />
        </div>

        {/* Real CPP note */}
        <div style={{ background: "rgba(74, 84, 225,0.06)", border: "1px solid rgba(74, 84, 225,0.2)", borderRadius: "10px", padding: "12px 18px", fontSize: "12px", color: "#4a5670" }}>
          <strong style={{ color: "#4a54e1" }}>Real CPP note:</strong> Meta attributes {totalPurchases} purchases, Shopify shows {totalOrders} actual orders. Real CPP = {inr(realCPP)} · Real ROAS = {realROAS.toFixed(2)}x (revenue ex-GST ÷ spend). Meta&apos;s inflated ROAS excluded.
        </div>

        {/* Ad Health + AI Analysis */}
        <AdHealthSection />

        {/* Spend vs Revenue chart */}
        <Section title="Daily Spend vs Revenue" sub="Meta spend (bar) · Shopify revenue (line)">
          <div style={{ padding: "16px" }}>
            <ResponsiveContainer width="100%" height={240}>
              {/* One ₹ axis for both (was two identical ₹ axes), and a
                  ComposedChart: a Line inside a BarChart is never drawn, so
                  the revenue line was missing. Colours follow the entity
                  across the dashboard: revenue = blue, ad spend = orange. */}
              <ComposedChart data={chartData} margin={{ top: 8, right: 8, bottom: 0, left: 4 }} barCategoryGap="24%">
                <CartesianGrid stroke="#eef0f5" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} interval={chartInterval} dy={6} />
                <YAxis tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} tickFormatter={(v) => inrK(v)} width={52} />
                <Tooltip content={<ChartTooltip />} cursor={{ fill: "rgba(74,84,225,0.06)" }} />
                <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: "12px", paddingTop: "8px", color: "#4a5670" }} />
                <Bar dataKey="spend" name="Ad Spend" fill="#eb6834" radius={[4, 4, 0, 0]} maxBarSize={28} />
                <Line type="monotone" dataKey="revenue" name="Revenue" stroke="#2a78d6" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </Section>

        {/* Sales by platform — Facebook vs Instagram */}
        <PlatformSplitSection startDate={startDate} endDate={endDate} />

        {/* 2-col: ROAS trend + CTR trend */}
        <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <Section title="Daily ROAS Trend" sub="Real ROAS = Shopify revenue ÷ Meta spend">
            <div style={{ padding: "16px" }}>
              <ResponsiveContainer width="100%" height={180}>
                <LineChart data={chartData} margin={{ top: 4, right: 4, bottom: 4, left: 10 }}>
                  <CartesianGrid stroke="#eef0f5" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} interval={chartInterval} />
                  <YAxis tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}x`} width={35} />
                  <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid #d6dbe6", borderRadius: "8px", fontSize: "12px" }} formatter={(v) => [`${Number(v).toFixed(2)}x`, "ROAS"]} />
                  <ReferenceLine y={4} stroke="#0f9960" strokeDasharray="4 2" strokeWidth={1} label={{ value: "4x target", fill: "#0f9960", fontSize: 10 }} />
                  <ReferenceLine y={3} stroke="#b45309" strokeDasharray="4 2" strokeWidth={1} />
                  <Line type="monotone" dataKey="roas" name="ROAS" stroke="#2a78d6" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Section>
          <Section title="CTR Trend" sub="Daily click-through rate (%)">
            <div style={{ padding: "16px" }}>
              <ResponsiveContainer width="100%" height={180}>
                <LineChart data={ctrData} margin={{ top: 4, right: 4, bottom: 4, left: 10 }}>
                  <CartesianGrid stroke="#eef0f5" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} interval={chartInterval} />
                  <YAxis tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}%`} width={35} domain={[2, 4]} />
                  <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid #d6dbe6", borderRadius: "8px", fontSize: "12px" }} formatter={(v) => [`${Number(v).toFixed(2)}%`, "CTR"]} />
                  <Line type="monotone" dataKey="ctr" name="CTR" stroke="#2a78d6" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Section>
        </div>

        {/* 2-col: CPM trend + Frequency trend */}
        <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          <Section title="CPM Trend" sub="Cost per 1,000 impressions">
            <div style={{ padding: "16px" }}>
              <ResponsiveContainer width="100%" height={180}>
                <LineChart data={cpmData} margin={{ top: 4, right: 4, bottom: 4, left: 10 }}>
                  <CartesianGrid stroke="#eef0f5" />
                  <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} interval={chartInterval} />
                  <YAxis tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} tickFormatter={(v) => inrK(v)} width={45} />
                  <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid #d6dbe6", borderRadius: "8px", fontSize: "12px" }} formatter={(v) => [inr(Number(v)), "CPM"]} />
                  <Line type="monotone" dataKey="cpm" name="CPM" stroke="#2a78d6" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </Section>
          <Section title="Frequency Trend" sub="Avg times a person saw your ad · 3+ often signals fatigue">
            {!hasReachData ? (
              <div style={{ padding: "20px 16px", color: "#8a94aa", fontSize: "13px" }}>
                Reach data not yet synced — run ↻ Sync Meta to backfill.
              </div>
            ) : (
              <div style={{ padding: "16px" }}>
                <ResponsiveContainer width="100%" height={180}>
                  <LineChart data={frequencyData} margin={{ top: 4, right: 4, bottom: 4, left: 10 }}>
                    <CartesianGrid stroke="#eef0f5" />
                    <XAxis dataKey="label" tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} interval={chartInterval} />
                    <YAxis tick={{ fontSize: 10, fill: "#8a94aa" }} tickLine={false} axisLine={false} tickFormatter={(v) => `${v}x`} width={35} />
                    <Tooltip contentStyle={{ background: "#ffffff", border: "1px solid #d6dbe6", borderRadius: "8px", fontSize: "12px" }} formatter={(v) => [`${Number(v).toFixed(2)}x`, "Frequency"]} />
                    <ReferenceLine y={3} stroke="#b45309" strokeDasharray="4 2" strokeWidth={1} label={{ value: "fatigue", fill: "#b45309", fontSize: 10 }} />
                    <Line type="monotone" dataKey="frequency" name="Frequency" stroke="#2a78d6" strokeWidth={2} dot={false} activeDot={{ r: 4 }} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            )}
          </Section>
        </div>

        {/* Best/worst day analysis */}
        <div className="grid-stack-mobile" style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "16px" }}>
          {(() => {
            const sorted = [...chartData].filter((d) => d.orders > 0).sort((a, b) => b.roas - a.roas);
            // Below 6 distinct days, top-3/bottom-3 necessarily overlap (or
            // outright coincide, e.g. 3 days total = same 3 days in both
            // lists) — collapse to one ranked list instead of two lists that
            // repeat each other. MIN_DAYS_FOR_SPLIT is exactly 2×3 since each
            // list shows up to 3 days.
            const MIN_DAYS_FOR_SPLIT = 6;
            const row = (d: (typeof sorted)[number], color: string) => (
              <div key={d.label} style={{ display: "flex", justifyContent: "space-between", padding: "10px 16px", borderBottom: "1px solid #e6e9f1" }}>
                <div>
                  <span style={{ fontSize: "13px", color: "#101a33", fontWeight: 500 }}>{d.label}</span>
                  <span style={{ fontSize: "12px", color: "#4a5670", marginLeft: "8px" }}>{d.orders} orders</span>
                </div>
                <div style={{ textAlign: "right" }}>
                  <span style={{ fontSize: "13px", fontWeight: 700, color }}>{d.roas.toFixed(2)}x ROAS</span>
                  <span style={{ fontSize: "12px", color: "#8a94aa", marginLeft: "8px" }}>{inrK(d.spend)} spend</span>
                </div>
              </div>
            );

            if (sorted.length < MIN_DAYS_FOR_SPLIT) {
              return (
                <div style={{ gridColumn: "1 / -1" }}>
                  <Section title="ROAS by Day" sub={`${sorted.length} day${sorted.length !== 1 ? "s" : ""} in range — best to worst`}>
                    <div style={{ padding: "4px 0" }}>
                      {sorted.length === 0 ? (
                        <div style={{ padding: "20px 16px", color: "#8a94aa", fontSize: "13px" }}>No data in range</div>
                      ) : sorted.map((d, i) => row(d, i === 0 ? "#0f9960" : i === sorted.length - 1 ? "#dc2f4a" : d.roas >= 1 ? "#b45309" : "#dc2f4a"))}
                    </div>
                  </Section>
                </div>
              );
            }

            const best3 = sorted.slice(0, 3);
            const worst3 = sorted.slice(-3).reverse();
            return (
              <>
                <Section title="Best ROAS Days" sub="Top 3 performing days in range">
                  <div style={{ padding: "4px 0" }}>{best3.map((d) => row(d, "#0f9960"))}</div>
                </Section>
                <Section title="Worst ROAS Days" sub="3 lowest performing days in range">
                  <div style={{ padding: "4px 0" }}>{worst3.map((d) => row(d, d.roas >= 1 ? "#b45309" : "#dc2f4a"))}</div>
                </Section>
              </>
            );
          })()}
        </div>

        {/* Creative performance — video vs image */}
        <CreativePerformanceSection startDate={startDate} endDate={endDate} />

        {/* X (Twitter) Conversions API log, Zyvor only */}
        {storeHas(params?.store, "x-conversions") && <XConversionsPanel />}
      </div>
    </div>
  );
}
