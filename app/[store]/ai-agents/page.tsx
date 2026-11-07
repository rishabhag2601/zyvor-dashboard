"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import type { AgentsSnapshot, AgentStatus, AgentId, AgentState } from "@/lib/aiAgents/status";
import s from "./agents.module.css";

// AI Agents (Zyvor-only, 2026-10-18): a live floor of every AI agent working
// on the dashboard. Each agent is a pod that sleeps (night pod, Zzz) between
// runs and wakes up with its current task while it works. Read-only; data
// from /api/ai-agents/status (lib/aiAgents/status.ts), polled every 5s while
// the tab is visible.

const POLL_MS = 5_000;

const HUE: Record<AgentId, string> = {
  "cod-caller": "#c4953f",
  "ndr-caller": "#d0743c",
  "ndr-raiser": "#2a9d8f",
  "ndr-follower": "#1f7a6d",
  "ndr-replier": "#2a78d6",
  "support-inbox": "#7c5cd6",
  "order-desk": "#4f8a3c",
  "image-inspector": "#a2459c",
  "reply-writer": "#5b6bd6",
  "social-comments": "#d6457a",
  "instagram-dms": "#c13584",
};

const STATE_LABEL: Record<AgentState, string> = {
  working: "Working",
  on_call: "On a call",
  sleeping: "Sleeping",
  blocked: "Blocked",
  off: "Switched off",
};

function clockIST(d: Date) {
  return d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}
function timeIST(iso: string) {
  return new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
}
function duration(ms: number) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m ${String(sec % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, "0")}m`;
}
function ago(iso: string, now: number) {
  const ms = now - new Date(iso).getTime();
  if (ms < 60_000) return "just now";
  return `${duration(ms).split(" ")[0]} ago`;
}
function wakeText(iso: string, now: number) {
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return "waking up…";
  if (ms > 6 * 3_600_000) return `wakes at ${timeIST(iso)}`;
  return `wakes in ${duration(ms)}`;
}

function Bot({ state, hue }: { state: AgentState; hue: string }) {
  const asleep = state === "sleeping" || state === "off";
  return (
    <div className={s.avatar} data-state={state} style={{ ["--hue" as string]: hue }}>
      {state === "on_call" && (<><span className={s.ring} /><span className={s.ring} /></>)}
      <svg viewBox="0 0 64 64" aria-hidden>
        <g className={s.bot}>
          <line x1="32" y1="14" x2="32" y2="7" stroke="#4a505a" strokeWidth="2.4" strokeLinecap="round" />
          <circle className={s.antennaLight} cx="32" cy="6" r="3.2" />
          <rect x="11" y="14" width="42" height="36" rx="12" fill={hue} />
          <rect x="15" y="20" width="34" height="24" rx="8" fill="#15171b" />
          {asleep ? (
            <g stroke="#aab4d6" strokeWidth="2.2" strokeLinecap="round" fill="none">
              <path d="M21 32 q4 3 8 0" />
              <path d="M35 32 q4 3 8 0" />
            </g>
          ) : state === "blocked" ? (
            <g stroke="#ff9b8a" strokeWidth="2.4" strokeLinecap="round">
              <path d="M22 28 l6 6 M28 28 l-6 6" />
              <path d="M36 28 l6 6 M42 28 l-6 6" />
            </g>
          ) : (
            <g className={s.eyes}>
              <rect x="21" y="27" width="7" height="9" rx="3.5" fill="#f4f5f7" />
              <rect x="36" y="27" width="7" height="9" rx="3.5" fill="#f4f5f7" />
            </g>
          )}
          {state === "on_call" ? (
            <rect className={s.mouthTalk} x="28" y="39" width="8" height="3" rx="1.5" fill="#7fd8ff" />
          ) : state === "working" ? (
            <path d="M27 40 q5 3 10 0" stroke="#f4f5f7" strokeWidth="2" fill="none" strokeLinecap="round" />
          ) : (
            <path d="M28 40 h8" stroke="#6b717b" strokeWidth="2" strokeLinecap="round" />
          )}
          {state === "on_call" && (
            <g fill="none" stroke="#2b2f36" strokeWidth="3" strokeLinecap="round">
              <path d="M9 32 q0 -24 23 -24 q23 0 23 24" />
              <rect x="5" y="28" width="7" height="12" rx="3" fill="#2b2f36" stroke="none" />
              <rect x="52" y="28" width="7" height="12" rx="3" fill="#2b2f36" stroke="none" />
              <path d="M8 40 q2 10 16 8" strokeWidth="2" />
            </g>
          )}
          <rect x="22" y="50" width="20" height="6" rx="3" fill="#4a505a" />
        </g>
      </svg>
      {state === "sleeping" && (
        <div className={s.zzz}><span>z</span><span>z</span><span>Z</span></div>
      )}
    </div>
  );
}

function StatusLine({ a, now }: { a: AgentStatus; now: number }) {
  if (a.state === "on_call") {
    return (
      <div className={s.status}>
        <span className={s.wave}><i /><i /><i /><i /><i /></span>
        <div className={s.statusText}>
          {a.task}
          {a.taskStartedAt && <div className={s.statusSub}>{duration(now - new Date(a.taskStartedAt).getTime())} on the line</div>}
        </div>
      </div>
    );
  }
  if (a.state === "working") {
    return (
      <div className={s.status}>
        <span className={s.typing}><i /><i /><i /></span>
        <div className={s.statusText}>
          {a.task}
          {a.taskStartedAt && <div className={s.statusSub}>for {duration(now - new Date(a.taskStartedAt).getTime())}</div>}
        </div>
      </div>
    );
  }
  if (a.state === "sleeping") {
    return (
      <div className={s.status}>
        <span className={s.moon}>☾</span>
        <div className={s.statusText}>
          Sleeping
          <div className={s.statusSub}>{a.nextWakeAt ? wakeText(a.nextWakeAt, now) : "wakes when you start a call"}</div>
        </div>
      </div>
    );
  }
  return (
    <div className={s.status}>
      <div className={s.statusText}>
        {a.state === "off" ? "Switched off" : "Can't work right now"}
        {a.note && <div className={s.statusSub}>{a.note}</div>}
      </div>
    </div>
  );
}

function Pod({ a, now, base }: { a: AgentStatus; now: number; base: string }) {
  const hue = HUE[a.id];
  const max = Math.max(1, ...a.hourly);
  const hourNow = Number(new Date(now).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hour12: false })) % 24;
  return (
    <article className={s.pod} data-state={a.state} style={{ ["--hue" as string]: hue }}>
      <div className={s.podHead}>
        <Bot state={a.state} hue={hue} />
        <div style={{ minWidth: 0 }}>
          <div className={s.podName}>{a.name}</div>
          <div className={s.podRole}>{a.role}</div>
        </div>
        <span className={s.pill} data-state={a.state}><i />{STATE_LABEL[a.state]}</span>
      </div>

      <StatusLine a={a} now={now} />
      {a.progress && a.progress.total > 0 && (
        <div className={s.progress} title={`${a.progress.done} of ${a.progress.total}`}>
          <span style={{ width: `${Math.round((a.progress.done / a.progress.total) * 100)}%` }} />
        </div>
      )}
      {a.note && a.state !== "off" && a.state !== "blocked" && <div className={s.note}>{a.note}</div>}

      {a.today.length > 0 && (
        <div className={s.today}>
          {a.today.map((t) => (
            <div key={t.label} className={s.todayCell} data-tone={t.tone}>
              <b>{t.value}</b>
              <span>{t.label}</span>
            </div>
          ))}
        </div>
      )}

      <div className={s.shift} title="Activity per hour today (IST)">
        <div className={s.shiftBars}>
          {a.hourly.map((n, h) => (
            <i
              key={h}
              data-empty={n === 0}
              data-now={h === hourNow}
              style={{ height: n === 0 ? undefined : `${Math.max(15, (n / max) * 100)}%` }}
              title={`${String(h).padStart(2, "0")}:00 · ${n} ${n === 1 ? "action" : "actions"}`}
            />
          ))}
        </div>
        <div className={s.shiftAxis}><span>00</span><span>06</span><span>12</span><span>18</span><span>24</span></div>
      </div>

      <div className={s.foot}>
        <span className={s.footLast} data-ok={a.lastRun ? a.lastRun.ok : undefined} title={a.lastRun?.summary}>
          {a.lastRun ? `Last: ${a.lastRun.summary} · ${ago(a.lastRun.at, now)}` : "No runs yet"}
          {" · "}{a.schedule}
        </span>
        {a.needsYou && (
          <Link className={s.needs} href={`${base}${a.needsYou.href}`}>
            {a.needsYou.count} {a.needsYou.label} →
          </Link>
        )}
      </div>
    </article>
  );
}

export default function AiAgentsPage() {
  const params = useParams<{ store: string }>();
  const base = `/${params.store}`;
  const [snap, setSnap] = useState<AgentsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [filter, setFilter] = useState<AgentId | "all">("all");
  const seen = useRef<Set<string> | null>(null);
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  useEffect(() => {
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      if (document.hidden) { timer = setTimeout(load, POLL_MS); return; }
      try {
        const r = await fetch("/api/ai-agents/status", { cache: "no-store" });
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        if (stop) return;
        const keys = (d as AgentsSnapshot).feed.map((e) => `${e.at}|${e.agent}|${e.text}`);
        // First load marks nothing as new; later loads flash what arrived.
        if (seen.current) setFresh(new Set(keys.filter((k) => !seen.current!.has(k))));
        seen.current = new Set(keys);
        setSnap(d);
        setError(null);
      } catch (err) {
        if (!stop) setError(err instanceof Error ? err.message : String(err));
      }
      if (!stop) timer = setTimeout(load, POLL_MS);
    }
    load();
    return () => { stop = true; clearTimeout(timer); };
  }, []);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const counts = useMemo(() => {
    const c = { awake: 0, call: 0, sleeping: 0, blocked: 0 };
    for (const a of snap?.agents ?? []) {
      if (a.state === "working") c.awake++;
      else if (a.state === "on_call") { c.awake++; c.call++; }
      else if (a.state === "sleeping") c.sleeping++;
      else if (a.state === "blocked") c.blocked++;
    }
    return c;
  }, [snap]);

  const nextUp = useMemo(() => {
    const sleepers = (snap?.agents ?? []).filter((a) => a.state === "sleeping" && a.nextWakeAt);
    sleepers.sort((a, b) => a.nextWakeAt!.localeCompare(b.nextWakeAt!));
    return sleepers[0] ?? null;
  }, [snap]);

  const names = useMemo(() => new Map((snap?.agents ?? []).map((a) => [a.id, a.name])), [snap]);
  const feed = (snap?.feed ?? []).filter((e) => filter === "all" || e.agent === filter);
  const stale = snap ? now - new Date(snap.generatedAt).getTime() > 30_000 : false;

  return (
    <div className={s.page}>
      <section className={s.hero}>
        <div className={s.heroTitle}>
          <h1><span className={s.liveDot} data-stale={stale || !!error} />AI Agents</h1>
          <p>
            Live floor · <span className={s.clock}>{clockIST(new Date(now))} IST</span>
            {nextUp?.nextWakeAt && <> · next up: {nextUp.name}, {wakeText(nextUp.nextWakeAt, now)}</>}
          </p>
        </div>
        <div className={s.heroStats}>
          <div className={s.heroStat} data-tone="awake"><b>{counts.awake}</b><span>awake</span></div>
          <div className={s.heroStat} data-tone="call"><b>{counts.call}</b><span>on a call</span></div>
          <div className={s.heroStat}><b>{counts.sleeping}</b><span>sleeping</span></div>
          {counts.blocked > 0 && <div className={s.heroStat} data-tone="blocked"><b>{counts.blocked}</b><span>blocked</span></div>}
          {snap && (
            <div className={s.heroStat} title="Live calls on the voice agent / its limit">
              <b>{snap.voiceLine.reachable ? `${snap.voiceLine.active}/${snap.voiceLine.max}` : "down"}</b>
              <span>voice line</span>
              {snap.voiceLine.reachable && (
                <div className={s.line}>
                  {Array.from({ length: snap.voiceLine.max }, (_, i) => <span key={i} className={s.lineSlot} data-busy={i < snap.voiceLine.active} />)}
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {error && <div className={s.error}>Could not refresh: {error}{snap ? " (showing the last update)" : ""}</div>}

      <section className={s.floor}>
        {(snap?.agents ?? []).map((a) => <Pod key={a.id} a={a} now={now} base={base} />)}
      </section>

      <section className={s.lower}>
        <div className={s.panel}>
          <div className={s.panelHead}>
            <h2>Floor log</h2>
            <span>last 24 hours, newest first</span>
          </div>
          <div className={s.filters}>
            <button className={s.chip} data-on={filter === "all"} onClick={() => setFilter("all")}>All agents</button>
            {(snap?.agents ?? []).map((a) => (
              <button key={a.id} className={s.chip} data-on={filter === a.id} onClick={() => setFilter(a.id)} style={{ ["--hue" as string]: HUE[a.id] }}>
                <i />{a.name}
              </button>
            ))}
          </div>
          {feed.length === 0 ? (
            <div className={s.empty}>{snap ? "Nothing yet. The agents' work shows up here as it happens." : "Loading…"}</div>
          ) : (
            <ul className={s.feed}>
              {feed.map((e, i) => {
                const key = `${e.at}|${e.agent}|${e.text}`;
                return (
                  <li key={`${key}#${i}`} className={s.feedItem} data-kind={e.kind} data-fresh={fresh.has(key)} style={{ ["--hue" as string]: HUE[e.agent] }}>
                    <span className={s.feedTime}>{timeIST(e.at)}</span>
                    <span className={s.feedDot} />
                    <span><span className={s.feedAgent}>{names.get(e.agent)}</span><span className={s.feedText}>{e.text}</span></span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
