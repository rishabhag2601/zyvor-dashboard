import { open } from "node:fs/promises";
import { join } from "node:path";
import { getDb, mainDb } from "@/lib/db";
import { getCallAllRun } from "@/lib/voiceAgent/aiCallAllRunner";
import { getAutoCallRun, AUTO_CALL_SLOTS, AUTO_COD_KEY, AUTO_NDR_KEY } from "@/lib/voiceAgent/autoCalling";
import { CALL_RESULT_ENDPOINTS } from "@/lib/voiceAgent/callResultEndpoints";
import { getAgentPulse, type PulseAgentId } from "./pulse";

// Live state of every AI agent for the AI Agents page (2026-10-18, Zyvor
// only). Read-only: it never starts, stops or changes an agent. Sources:
//   - callers: the in-memory Call All / auto-calling runs, the voice agent's
//     /health (live call count), and VoiceAgentLog (a dial with no result yet
//     is a call in progress);
//   - cron agents: lib/aiAgents/pulse.ts (live run), else the tail of the
//     cron's own log file (last run), plus the crontab schedule for the next
//     wake-up;
//   - activity: each agent's own audit rows (VoiceAgentLog, NdrAction,
//     NdrAutoReplyLog, SupportEmailDraft, AdCommentLog).
// No phone numbers or customer names leave this file: orders by number only.

const BRAND = "zyvor" as const;
const LOG_DIR = join(process.cwd(), "logs");
const AUTO_SEND_ALL_KEY = "zyvor:support_auto_send_all"; // lib/supportAgents/pipeline.ts

export type AgentId = "cod-caller" | "ndr-caller" | PulseAgentId;
export type AgentState = "working" | "on_call" | "sleeping" | "blocked" | "off";

export interface AgentEvent {
  at: string;
  agent: AgentId;
  kind: "good" | "bad" | "neutral" | "warn";
  text: string;
}

export interface AgentStatus {
  id: AgentId;
  name: string;
  role: string;
  schedule: string;
  state: AgentState;
  task: string | null;
  taskStartedAt: string | null;
  progress: { done: number; total: number } | null;
  nextWakeAt: string | null;
  lastRun: { at: string; ok: boolean; summary: string } | null;
  today: { label: string; value: number; tone?: "good" | "bad" | "warn" }[];
  needsYou: { label: string; count: number; href: string } | null;
  hourly: number[]; // 24 IST hours of today, events per hour
  note: string | null;
}

export interface AgentsSnapshot {
  generatedAt: string;
  voiceLine: { reachable: boolean; active: number; max: number };
  agents: AgentStatus[];
  feed: AgentEvent[];
}

// ── time helpers ────────────────────────────────────────────────────────
const IST_OFFSET_MS = 330 * 60_000;
function istDayStart(now: Date): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
}
function istHour(d: Date): number {
  return new Date(d.getTime() + IST_OFFSET_MS).getUTCHours();
}

// Next time a cron line fires, by stepping minute by minute (at most 2 days).
// matches gets the UTC minute; delaySec is the line's leading `sleep`.
function nextCronRun(now: Date, matches: (utc: Date) => boolean, delaySec: number): string | null {
  const t = new Date(now);
  t.setUTCSeconds(0, 0);
  for (let i = 0; i < 2 * 1440; i++, t.setUTCMinutes(t.getUTCMinutes() + 1)) {
    const fire = t.getTime() + delaySec * 1000;
    if (fire > now.getTime() && matches(t)) return new Date(fire).toISOString();
  }
  return null;
}
const everyN = (n: number, offset: number) => (t: Date) => t.getUTCMinutes() % n === offset;

// auto-calling-cron.mjs: `2-59/5 5-16 * * *` + sleep 50, and the app only
// dials when that tick falls inside an IST slot window.
function nextAutoCallTick(now: Date): string | null {
  return nextCronRun(now, (t) => {
    if (t.getUTCMinutes() % 5 !== 2 || t.getUTCHours() < 5 || t.getUTCHours() > 16) return false;
    const istMin = (t.getUTCHours() * 60 + t.getUTCMinutes() + 330) % 1440;
    return AUTO_CALL_SLOTS.some((s) => istMin >= s.start && istMin < s.end);
  }, 50);
}

// Last line of a cron log that matches `re`, read from the file's tail only.
async function lastLogLine(file: string, re: RegExp): Promise<{ at: string; text: string; ok: boolean } | null> {
  let fh;
  try {
    fh = await open(join(LOG_DIR, file), "r");
  } catch {
    return null; // no log yet: the cron has never run on this box
  }
  try {
    const { size } = await fh.stat();
    const len = Math.min(size, 16_384);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n").reverse();
    for (const line of lines) {
      const m = line.match(/^\[(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\]\s+(.*)$/);
      if (m && (re.test(m[2]) || /FATAL/.test(m[2]))) return { at: m[1], text: m[2].replace(re, "").trim(), ok: !/FATAL/.test(m[2]) };
    }
    return null;
  } finally {
    await fh.close();
  }
}

async function voiceHealth(): Promise<AgentsSnapshot["voiceLine"]> {
  const url = (process.env.VOICE_AGENT_URL ?? "").replace(/\/+$/, "");
  if (!url) return { reachable: false, active: 0, max: 0 };
  try {
    const r = await fetch(`${url}/health`, { signal: AbortSignal.timeout(2500), cache: "no-store" });
    if (!r.ok) return { reachable: false, active: 0, max: 0 };
    const d = await r.json();
    return { reachable: true, active: Number(d.active_calls) || 0, max: Number(d.max_concurrent_calls) || 0 };
  } catch {
    return { reachable: false, active: 0, max: 0 };
  }
}

const COD_OUTCOME: Record<string, { text: string; kind: AgentEvent["kind"] }> = {
  confirmed: { text: "confirmed", kind: "good" },
  cancelled: { text: "cancelled on call", kind: "bad" },
  unclear: { text: "unclear, will call again", kind: "warn" },
  not_reachable: { text: "not reachable", kind: "neutral" },
  wrong_person: { text: "wrong person", kind: "bad" },
};
const NDR_OUTCOME: Record<string, { text: string; kind: AgentEvent["kind"] }> = {
  reattempt: { text: "agreed to re-delivery", kind: "good" },
  refused: { text: "refused the parcel", kind: "bad" },
  unclear: { text: "unclear", kind: "warn" },
  not_reachable: { text: "not reachable", kind: "neutral" },
  wrong_person: { text: "wrong person", kind: "bad" },
};

// "checked=83 raised=0 failed=0" from a cron log line -> "Checked 83, raised 0, failed 0".
function logSummary(text: string, keys: [string, string][]): string {
  const parts = keys.flatMap(([k, label]) => {
    const m = text.match(new RegExp(`\\b${k}=(\\d+)`));
    return m ? [`${label} ${m[1]}`] : [];
  });
  return parts.length ? parts.join(", ").replace(/^./, (c) => c.toUpperCase()) : text;
}

const trim = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

async function build(): Promise<AgentsSnapshot> {
  const now = new Date();
  const dayStart = istDayStart(now);
  const since = new Date(Math.min(dayStart.getTime(), now.getTime() - 24 * 3_600_000));
  const db = getDb(BRAND);

  const [voiceLine, settingRows, callLogs, ndrActions, replyLogs, drafts, inbound, commentLogs, pendingDrafts, flaggedReplies, newComments, replySettings, cases, openActions, logs, dmWaiting] = await Promise.all([
    voiceHealth(),
    mainDb.setting.findMany({ where: { key: { in: ["zyvor:ai_calling_enabled", AUTO_COD_KEY, AUTO_NDR_KEY, "zyvor:ndr_auto_raise_enabled", "zyvor:ndr_followup_enabled", "zyvor:support_auto_send_status", AUTO_SEND_ALL_KEY] } } }),
    db.voiceAgentLog.findMany({
      where: { brand: BRAND, createdAt: { gte: since }, endpoint: { in: ["trigger-call", "ndr-trigger-call", "ndr-call-webhook", ...CALL_RESULT_ENDPOINTS] } },
      select: { endpoint: true, orderId: true, outcome: true, resultOk: true, createdAt: true },
      orderBy: { createdAt: "asc" },
    }),
    db.ndrAction.findMany({ where: { brand: BRAND, action: { in: ["REATTEMPT", "FOLLOW_UP"] }, createdAt: { gte: since } }, select: { orderId: true, action: true, status: true, createdAt: true } }),
    db.ndrAutoReplyLog.findMany({ where: { brand: BRAND, createdAt: { gte: since } }, select: { orderName: true, category: true, action: true, createdAt: true } }),
    db.supportEmailDraft.findMany({ where: { brand: BRAND, OR: [{ createdAt: { gte: since } }, { sentAt: { gte: since } }] }, select: { subject: true, status: true, createdBy: true, approvedBy: true, createdAt: true, sentAt: true } }),
    db.supportEmail.findMany({ where: { brand: BRAND, direction: "in", createdAt: { gte: since } }, select: { category: true, subject: true, createdAt: true } }),
    db.adCommentLog.findMany({ where: { brand: BRAND, actor: "auto", createdAt: { gte: since } }, select: { action: true, ok: true, createdAt: true } }),
    db.supportEmailDraft.count({ where: { brand: BRAND, status: "pending" } }),
    db.ndrAutoReplyLog.count({ where: { brand: BRAND, action: "FLAGGED", createdAt: { gte: dayStart } } }),
    db.adComment.count({ where: { brand: BRAND, status: "new", classification: { not: "" } } }),
    db.ndrAutoReplySettings.findUnique({ where: { brand: BRAND } }),
    db.supportCase.findMany({ where: { brand: BRAND, createdAt: { gte: since } }, select: { orderName: true, intent: true, decision: true, actionType: true, fee: true, sentAuto: true, held: true, lookupJson: true, visionJson: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    db.supportCase.count({ where: { brand: BRAND, actionStatus: "open" } }),
    Promise.all([
      lastLogLine("ndr-auto-raise.log", /^ndr auto-raise:/),
      lastLogLine("ndr-ticket-followup.log", /^ndr follow-up:/),
      lastLogLine("ndr-auto-reply.log", /^auto-reply pass:/),
      lastLogLine("support-email-sync.log", /^support email sync:/),
      lastLogLine("ad-comments-sync-zyvor.log", /^comments sync:/),
      lastLogLine("ig-dm-sync.log", /^ig dm sync:/),
    ]),
    db.igConversation.count({ where: { brand: BRAND, status: "new" } }),
  ]);
  const setting = (k: string) => settingRows.find((r) => r.key === k)?.value;
  const feed: AgentEvent[] = [];
  const hourly = (agent: AgentId) => {
    const h = new Array(24).fill(0);
    for (const e of feed) if (e.agent === agent && new Date(e.at) >= dayStart) h[istHour(new Date(e.at))]++;
    return h;
  };
  const isToday = (d: Date) => d >= dayStart;

  // ── callers ────────────────────────────────────────────────────────────
  const pending = new Map<string, { at: Date; queue: "cod" | "ndr" }>(); // dial with no result yet
  const counts = { cod: { dialled: 0 } as Record<string, number>, ndr: { dialled: 0 } as Record<string, number> };
  for (const l of callLogs) {
    const order = l.orderId ?? "?";
    const queue = l.endpoint === "trigger-call" || (CALL_RESULT_ENDPOINTS as readonly string[]).includes(l.endpoint) ? "cod" : "ndr";
    const key = `${queue}:${order}`;
    if (l.endpoint === "trigger-call" || l.endpoint === "ndr-trigger-call") {
      if (!l.resultOk) continue; // agent busy (429) and other refused dials: nothing was dialled
      pending.set(key, { at: l.createdAt, queue });
      if (isToday(l.createdAt)) counts[queue].dialled++;
      feed.push({ at: l.createdAt.toISOString(), agent: queue === "cod" ? "cod-caller" : "ndr-caller", kind: "neutral", text: `Dialling ${order}` });
    } else {
      pending.delete(key);
      const o = l.outcome ?? "no_outcome";
      if (isToday(l.createdAt)) counts[queue][o] = (counts[queue][o] ?? 0) + 1;
      const label = (queue === "cod" ? COD_OUTCOME : NDR_OUTCOME)[o] ?? { text: o.replace(/_/g, " "), kind: "neutral" as const };
      feed.push({ at: l.createdAt.toISOString(), agent: queue === "cod" ? "cod-caller" : "ndr-caller", kind: label.kind, text: `${order}: ${label.text}` });
    }
  }
  // A dial older than 15 min with no result never connected a report back;
  // the voice agent drops its own in-flight slot at the same age.
  const live = [...pending.entries()].filter(([, p]) => now.getTime() - p.at.getTime() < 15 * 60_000);

  const callAll = getCallAllRun();
  const autoRun = getAutoCallRun();
  const autoCurrent = autoRun?.status === "running" && autoRun.current ? autoRun.targets.find((t) => t.orderName === autoRun.current) : undefined;
  const nextAuto = nextAutoCallTick(now);

  function caller(queue: "cod" | "ndr"): AgentStatus {
    const id: AgentId = queue === "cod" ? "cod-caller" : "ndr-caller";
    const c = counts[queue];
    const autoOn = setting(queue === "cod" ? AUTO_COD_KEY : AUTO_NDR_KEY) === "true";
    const base: AgentStatus = {
      id,
      name: queue === "cod" ? "Simran · COD" : "Simran · NDR",
      role: queue === "cod" ? "Calls COD customers to confirm their order" : "Calls NDR customers to fix a failed delivery",
      schedule: autoOn ? "Auto at 11:00, 17:00, 19:00, 21:00" : "Manual calls only",
      state: "sleeping",
      task: null,
      taskStartedAt: null,
      progress: null,
      nextWakeAt: autoOn ? nextAuto : null,
      lastRun: null,
      today: queue === "cod"
        ? [{ label: "Dialled", value: c.dialled }, { label: "Confirmed", value: c.confirmed ?? 0, tone: "good" }, { label: "Cancelled", value: c.cancelled ?? 0, tone: "bad" }, { label: "No answer", value: c.not_reachable ?? 0 }]
        : [{ label: "Dialled", value: c.dialled }, { label: "Re-delivery", value: c.reattempt ?? 0, tone: "good" }, { label: "Refused", value: c.refused ?? 0, tone: "bad" }, { label: "No answer", value: c.not_reachable ?? 0 }],
      needsYou: (c.unclear ?? 0) > 0 ? { label: "unclear calls today", count: c.unclear, href: queue === "cod" ? "/ai-calling" : "/shipping?tab=ndr" } : null,
      hourly: hourly(id),
      note: null,
    };
    const lastResult = [...feed].reverse().find((e) => e.agent === id && !e.text.startsWith("Dialling"));
    if (lastResult) base.lastRun = { at: lastResult.at, ok: true, summary: lastResult.text };

    if (queue === "cod" && setting("zyvor:ai_calling_enabled") !== "true") return { ...base, state: "off", nextWakeAt: null, note: "AI Calling is switched off" };
    const mine = live.filter(([, p]) => p.queue === queue);
    if (mine.length > 0) {
      const [key, p] = mine[mine.length - 1];
      // The agent's own count is the truth when we can read it: our dial row
      // can outlive a call whose result webhook is still on its way.
      if (!voiceLine.reachable || voiceLine.active > 0) return { ...base, state: "on_call", task: `On call about ${key.split(":")[1]}`, taskStartedAt: p.at.toISOString() };
      return { ...base, state: "working", task: `Checking the call result for ${key.split(":")[1]}`, taskStartedAt: p.at.toISOString() };
    }
    if (queue === "cod" && callAll?.status === "running") {
      return { ...base, state: "working", task: callAll.current ? `Call All: dialling ${callAll.current}` : "Call All: next order", taskStartedAt: callAll.startedAt, progress: { done: callAll.done, total: callAll.orderNames.length } };
    }
    if (autoRun?.status === "running") {
      const mineTargets = autoRun.targets.filter((t) => t.queue === queue);
      if (autoCurrent?.queue === queue) {
        return { ...base, state: "working", task: `Slot ${autoRun.slot.split("@")[1]}:00: dialling ${autoCurrent.orderName}`, taskStartedAt: autoRun.startedAt, progress: { done: autoRun.targets.indexOf(autoCurrent), total: autoRun.targets.length } };
      }
      if (mineTargets.length > 0) return { ...base, state: "working", task: `Slot ${autoRun.slot.split("@")[1]}:00: ${mineTargets.length} calls queued, waiting for the line`, taskStartedAt: autoRun.startedAt };
    }
    if (!voiceLine.reachable) return { ...base, state: "blocked", note: "Voice agent is not answering /health" };
    return base;
  }

  // ── cron agents ────────────────────────────────────────────────────────
  for (const a of ndrActions) {
    if (a.action === "FOLLOW_UP") {
      feed.push(a.status === "COMMENT_POSTED"
        ? { at: a.createdAt.toISOString(), agent: "ndr-follower", kind: "good", text: `Followed up ${a.orderId}'s quiet ticket` }
        : { at: a.createdAt.toISOString(), agent: "ndr-follower", kind: "bad", text: `Follow-up on ${a.orderId}'s ticket failed` });
      continue;
    }
    if (a.status !== "TICKET_RAISED") continue;
    feed.push({ at: a.createdAt.toISOString(), agent: "ndr-raiser", kind: "good", text: `Raised a reattempt ticket for ${a.orderId}` });
  }
  for (const r of replyLogs) {
    feed.push(r.action === "FLAGGED"
      ? { at: r.createdAt.toISOString(), agent: "ndr-replier", kind: "warn", text: `Flagged ${r.orderName} for review (${r.category.toLowerCase().replace(/_/g, " ")})` }
      : { at: r.createdAt.toISOString(), agent: "ndr-replier", kind: "good", text: `Replied on ${r.orderName}'s ticket (${r.category.toLowerCase().replace(/_/g, " ")})` });
  }
  for (const d of drafts) {
    if (d.createdBy === "ai" && d.createdAt >= since) feed.push({ at: d.createdAt.toISOString(), agent: "support-inbox", kind: "neutral", text: `Drafted a reply: "${trim(d.subject, 60)}"` });
    if (d.status === "sent" && d.approvedBy === "auto" && d.sentAt) feed.push({ at: d.sentAt.toISOString(), agent: "support-inbox", kind: "good", text: `Auto-sent an order-status reply: "${trim(d.subject, 50)}"` });
  }
  for (const m of inbound) {
    if (m.category === "SPAM") feed.push({ at: m.createdAt.toISOString(), agent: "support-inbox", kind: "neutral", text: "Filed a spam mail away" });
  }
  for (const l of commentLogs) {
    if (l.action.startsWith("dm-")) {
      const a = l.action.slice(3);
      const verb = a === "reply" ? "Replied to an Instagram DM" : a === "draft" ? "Drafted a DM reply" : a === "auto-reply-held" ? "Held a DM reply for you (checks)" : `${a} on a DM`;
      feed.push({ at: l.createdAt.toISOString(), agent: "instagram-dms", kind: l.ok ? (a === "auto-reply-held" ? "warn" : a === "draft" ? "neutral" : "good") : "bad", text: l.ok ? verb : `${verb} failed` });
      continue;
    }
    const verb = l.action === "reply" ? "Replied to a comment" : l.action === "hide" ? "Hid a spam comment" : l.action === "classify" ? "Sorted a comment" : l.action === "delete" ? "Deleted an abusive / brand-attack comment" : l.action === "delete-skipped" ? "Kept a flagged comment for you (second check said no)" : l.action === "auto-reply-held" ? "Held a reply for you (fact check)" : `${l.action} on a comment`;
    feed.push({ at: l.createdAt.toISOString(), agent: "social-comments", kind: l.ok ? (l.action === "hide" || l.action === "delete" || l.action === "auto-reply-held" ? "warn" : "good") : "bad", text: l.ok ? verb : `${verb} failed` });
  }

  // Support agents (lib/supportAgents/): one SupportCase per mail they handled.
  const caseStats = { looked: 0, found: 0, photos: 0, genuine: 0, rejectedPhotos: 0, sent: 0, held: 0, accepted: 0 };
  for (const c of cases) {
    const at = c.createdAt.toISOString();
    const today = isToday(c.createdAt);
    const lookup = JSON.parse(c.lookupJson) as { orders?: { orderName: string; verification: string }[] };
    const found = (lookup.orders ?? []).filter((o) => o.verification !== "weak");
    feed.push(found.length
      ? { at, agent: "order-desk", kind: "good", text: `Found ${found.map((o) => `${o.orderName} (${o.verification})`).join(", ")}` }
      : { at, agent: "order-desk", kind: "warn", text: "No order matched a mail, asked for the order number" });
    const v = JSON.parse(c.visionJson) as { ran?: boolean; customerImages?: number; condition?: string; damageKind?: string; wrongItem?: boolean; error?: string };
    const genuine = !!v.wrongItem || v.damageKind === "manufacturing_defect" || v.damageKind === "transit_damage";
    if (v.ran) feed.push({ at, agent: "image-inspector", kind: genuine ? "warn" : "neutral", text: `Checked ${v.customerImages ?? "the"} photo(s) for ${c.orderName || "a mail"}: ${(v.condition ?? "").replace(/_/g, " ")}${v.damageKind && v.damageKind !== "none" ? `, ${v.damageKind.replace(/_/g, " ")}` : ""}${v.wrongItem ? ", wrong item" : ""}` });
    else if (v.error) feed.push({ at, agent: "image-inspector", kind: "bad", text: `Photo check failed for ${c.orderName || "a mail"}` });
    const what = c.intent.replace(/_/g, " ");
    const text = c.decision === "accepted" ? `Accepted ${c.actionType || what} for ${c.orderName}${c.fee ? ` (₹${c.fee} fee)` : ""}`
      : c.decision === "denied" ? `Denied ${what} for ${c.orderName || "a mail"}`
      : c.decision === "need_info" ? `Asked for details (${what})`
      : c.decision === "hold" ? `Handed ${what} to the team`
      : `Answered ${what}${c.orderName ? ` for ${c.orderName}` : ""}`;
    feed.push({ at, agent: "reply-writer", kind: c.decision === "accepted" ? "good" : c.decision === "denied" ? "bad" : c.held ? "warn" : "neutral", text: `${text}${c.sentAuto ? " · sent" : " · held for review"}` });
    if (!today) continue;
    caseStats.looked++;
    if (found.length) caseStats.found++;
    if (v.ran) { caseStats.photos++; if (genuine) caseStats.genuine++; else caseStats.rejectedPhotos++; }
    if (c.sentAuto) caseStats.sent++; else caseStats.held++;
    if (c.decision === "accepted") caseStats.accepted++;
  }

  const [raiseLog, followLog, replyLog, inboxLog, commentLog, dmLog] = logs;
  function cronAgent(id: PulseAgentId, meta: { name: string; role: string; schedule: string; next: string | null; log: Awaited<ReturnType<typeof lastLogLine>>; logKeys: [string, string][] }): AgentStatus {
    const pulse = getAgentPulse(id);
    const lastRun = pulse.lastRun
      ? { at: pulse.lastRun.endedAt, ok: pulse.lastRun.ok, summary: pulse.lastRun.summary }
      : meta.log ? { at: meta.log.at, ok: meta.log.ok, summary: meta.log.text.startsWith("permission_pending") ? "Waiting for Meta permissions" : logSummary(meta.log.text, meta.logKeys) } : null;
    return {
      id, name: meta.name, role: meta.role, schedule: meta.schedule,
      state: pulse.running ? "working" : "sleeping",
      task: pulse.running?.task ?? null,
      taskStartedAt: pulse.running?.startedAt ?? null,
      progress: null,
      nextWakeAt: meta.next,
      lastRun,
      today: [],
      needsYou: null,
      hourly: hourly(id),
      note: lastRun && !lastRun.ok ? "Last run failed" : null,
    };
  }

  const todayCount = (agent: AgentId, pred: (e: AgentEvent) => boolean = () => true) => feed.filter((e) => e.agent === agent && new Date(e.at) >= dayStart && pred(e)).length;

  const raiser = cronAgent("ndr-raiser", { name: "Ticket Raiser", role: "Opens a reattempt ticket for every fresh NDR", schedule: "Every 15 min", next: nextCronRun(now, everyN(15, 9), 15), log: raiseLog, logKeys: [["checked", "checked"], ["raised", "raised"], ["failed", "failed"]] });
  raiser.today = [{ label: "Tickets raised", value: todayCount("ndr-raiser"), tone: "good" }];
  if (setting("zyvor:ndr_auto_raise_enabled") === "false") Object.assign(raiser, { state: "off", nextWakeAt: null, note: "Switched off (zyvor:ndr_auto_raise_enabled)" });

  // ndr-ticket-followup-cron.mjs: `30 5 * * *` + sleep 25 (11:00 IST).
  const follower = cronAgent("ndr-follower", { name: "Ticket Follow-up", role: "Chases quiet tickets of NDR orders the customer agreed to on a call", schedule: "Daily 11:00", next: nextCronRun(now, (t) => t.getUTCHours() === 5 && t.getUTCMinutes() === 30, 25), log: followLog, logKeys: [["agreed", "agreed"], ["posted", "followed up"], ["failed", "failed"]] });
  follower.today = [{ label: "Followed up", value: todayCount("ndr-follower", (e) => e.kind === "good"), tone: "good" }, { label: "Failed", value: todayCount("ndr-follower", (e) => e.kind === "bad"), tone: "bad" }];
  if (setting("zyvor:ndr_followup_enabled") === "false") Object.assign(follower, { state: "off", nextWakeAt: null, note: "Switched off (zyvor:ndr_followup_enabled)" });

  const replier = cronAgent("ndr-replier", { name: "Ticket Replier", role: "Reads courier NDR reasons and answers the ticket", schedule: "Every 5 min", next: nextCronRun(now, everyN(5, 1), 20), log: replyLog, logKeys: [["checked", "checked"], ["replied", "replied"], ["flagged", "flagged"], ["errors", "errors"]] });
  replier.today = [{ label: "Replied", value: todayCount("ndr-replier", (e) => e.kind === "good"), tone: "good" }, { label: "Flagged", value: flaggedReplies, tone: "warn" }];
  replier.needsYou = flaggedReplies > 0 ? { label: "flagged tickets today", count: flaggedReplies, href: "/shipping?tab=ndr" } : null;
  if (replySettings && !replySettings.autoReplyEnabled) Object.assign(replier, { state: "off", nextWakeAt: null, note: "Auto-reply is switched off" });

  const inbox = cronAgent("support-inbox", { name: "Inbox Agent", role: "Sorts support mail, drafts replies, sends status answers", schedule: "Every 5 min", next: nextCronRun(now, everyN(5, 4), 30), log: inboxLog, logKeys: [["classified", "classified"], ["drafted", "drafted"], ["autoSent", "auto-sent"], ["errors", "errors"]] });
  inbox.today = [
    { label: "Mails in", value: inbound.filter((m) => isToday(m.createdAt)).length },
    { label: "Drafted", value: todayCount("support-inbox", (e) => e.text.startsWith("Drafted")) },
    { label: "Auto-sent", value: todayCount("support-inbox", (e) => e.text.startsWith("Auto-sent")), tone: "good" },
  ];
  inbox.needsYou = pendingDrafts > 0 ? { label: "drafts waiting for Approve & Send", count: pendingDrafts, href: "/support" } : null;
  inbox.role = "Fetches support mail, sorts out spam and hands customers to the agents";

  const social = cronAgent("social-comments", { name: "Comments Agent", role: "Replies to comments in their own language (prices, order tracking), learns from your replies, deletes abuse and brand attacks", schedule: "Every 10 min", next: nextCronRun(now, everyN(10, 7), 0), log: commentLog, logKeys: [["new", "new"], ["classified", "classified"], ["autoReplied", "auto-replied"], ["autoHidden", "hidden"], ["autoDeleted", "deleted"]] });
  social.today = [{ label: "Auto actions", value: todayCount("social-comments") }];
  social.needsYou = newComments > 0 ? { label: "comments to review", count: newComments, href: "/support?tab=comments" } : null;
  if (social.lastRun?.summary === "Waiting for Meta permissions") {
    Object.assign(social, { state: social.state === "working" ? "working" : "blocked", note: "Waiting for Meta permissions on the ads token" });
  }

  const dms = cronAgent("instagram-dms", { name: "Instagram DM Agent", role: "Drafts DM replies in the customer's language with live order status and prices, learns from your replies", schedule: "Every 5 min", next: nextCronRun(now, everyN(5, 4), 35), log: dmLog, logKeys: [["new", "new messages"], ["waiting", "waiting"], ["drafted", "drafted"], ["autoSent", "auto-sent"], ["held", "held"]] });
  dms.today = [{ label: "Replies", value: todayCount("instagram-dms", (e) => e.text.startsWith("Replied")), tone: "good" }, { label: "Drafted", value: todayCount("instagram-dms", (e) => e.text.startsWith("Drafted")) }];
  dms.needsYou = dmWaiting > 0 ? { label: "DMs waiting", count: dmWaiting, href: "/support?tab=dms" } : null;

  const nextInbox = inbox.nextWakeAt;
  const supportAgent = (id: PulseAgentId, name: string, role: string): AgentStatus => {
    const a = cronAgent(id, { name, role, schedule: "Runs on each new support mail", next: nextInbox, log: null, logKeys: [] });
    if (!a.lastRun) {
      const last = [...feed].reverse().find((e) => e.agent === id);
      if (last) a.lastRun = { at: last.at, ok: last.kind !== "bad", summary: last.text };
    }
    return a;
  };
  const orderDesk = supportAgent("order-desk", "Order Desk", "Finds the customer's order by number, email, phone, name or AWB");
  orderDesk.today = [{ label: "Mails", value: caseStats.looked }, { label: "Order found", value: caseStats.found, tone: "good" }, { label: "Not found", value: caseStats.looked - caseStats.found, tone: "warn" }];
  const inspector = supportAgent("image-inspector", "Image Inspector", "Compares customer photos with the product's Shopify photos");
  inspector.today = [{ label: "Checked", value: caseStats.photos }, { label: "Real issue", value: caseStats.genuine, tone: "warn" }, { label: "No issue", value: caseStats.rejectedPhotos }];
  const writer = supportAgent("reply-writer", "Reply Writer", "Decides under the store policy, writes and sends the reply");
  writer.today = [{ label: "Sent", value: caseStats.sent, tone: "good" }, { label: "Held", value: caseStats.held, tone: "warn" }, { label: "Accepted", value: caseStats.accepted }];
  writer.needsYou = openActions > 0 ? { label: "accepted requests in Action Pending", count: openActions, href: "/support?tab=actions" } : null;
  if (setting(AUTO_SEND_ALL_KEY) !== "true") writer.note = "Auto-send is off: replies wait for you";

  feed.sort((a, b) => b.at.localeCompare(a.at));
  return {
    generatedAt: now.toISOString(),
    voiceLine,
    agents: [caller("cod"), caller("ndr"), raiser, follower, replier, inbox, orderDesk, inspector, writer, social, dms],
    feed: feed.slice(0, 60),
  };
}

// Several open tabs poll every few seconds; one build per 3s is plenty.
let cache: { at: number; value: Promise<AgentsSnapshot> } | null = null;
export function getAgentsSnapshot(): Promise<AgentsSnapshot> {
  if (cache && Date.now() - cache.at < 3_000) return cache.value;
  const value = build();
  cache = { at: Date.now(), value };
  value.catch(() => { cache = null; });
  return value;
}
