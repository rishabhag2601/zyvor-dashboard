// Live "is this agent working right now" registry for the AI Agents page
// (2026-10-18). The cron-driven agents (NDR ticket raiser, NDR ticket
// replier, support inbox, social comments) all run inside the dashboard
// process through their /api/internal/* route, so wrapping that route in
// trackAgentRun() tells the page exactly when a run starts and ends.
//
// In memory only, like the Call All / auto-calling runners: a dashboard
// restart forgets the last run, and lib/aiAgents/status.ts then falls back to
// the cron log file for "last run".

export type PulseAgentId = "ndr-raiser" | "ndr-follower" | "ndr-replier" | "support-inbox" | "social-comments" | "instagram-dms" | "order-desk" | "image-inspector" | "reply-writer";

export interface AgentPulse {
  running: { startedAt: string; task: string } | null;
  lastRun: { startedAt: string; endedAt: string; ok: boolean; summary: string } | null;
}

type State = Record<string, AgentPulse>;
const g = globalThis as unknown as { __aiAgentPulse?: State };
const state: State = g.__aiAgentPulse ?? (g.__aiAgentPulse = {});

export function getAgentPulse(id: PulseAgentId): AgentPulse {
  return state[id] ?? { running: null, lastRun: null };
}

// Runs fn and records it as one run of agent `id`. summarize turns the
// result into the one line the page shows. A thrown error is recorded as a
// failed run and re-thrown unchanged.
export async function trackAgentRun<T>(id: PulseAgentId, task: string, fn: () => Promise<T>, summarize: (r: T) => { ok: boolean; summary: string }): Promise<T> {
  const pulse = (state[id] ??= { running: null, lastRun: null });
  const startedAt = new Date().toISOString();
  pulse.running = { startedAt, task };
  try {
    const r = await fn();
    pulse.lastRun = { startedAt, endedAt: new Date().toISOString(), ...summarize(r) };
    return r;
  } catch (err) {
    pulse.lastRun = { startedAt, endedAt: new Date().toISOString(), ok: false, summary: err instanceof Error ? err.message : String(err) };
    throw err;
  } finally {
    pulse.running = null;
  }
}
