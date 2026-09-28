import { getDb } from "@/lib/db";
import { triggerAiConfirmationCall, VOICE_AGENT_BRAND } from "./aiCalling";
import { CALL_RESULT_ENDPOINTS } from "./callResultEndpoints";

// Server-side "Call All" for the AI Calling page. It used to be a loop in the
// browser, which stopped when the tab was closed or reloaded and slowed down
// when the tab was in the background (Chrome throttles hidden-tab timers).
// The loop now runs inside the dashboard process and the page only polls its
// progress. State is in memory: one run at a time, and a dashboard restart
// ends the run (the page then shows it as interrupted, never as finished).

const BUSY_RETRY_MS = 10_000;
const BUSY_MAX_TRIES = 60; // ~10 min waiting for one agent slot, same as the old browser loop

export interface CallAllRun {
  id: string;
  status: "running" | "finished" | "stopped" | "failed";
  startedAt: string;
  endedAt: string | null;
  startedBy: string | null;
  orderNames: string[];
  done: number;
  placed: number;
  skipped: { orderName: string; error: string }[];
  current: string | null;
  stopReason: string | null;
}

type State = { run: CallAllRun | null; stopRequested: boolean };
const g = globalThis as unknown as { __aiCallAll?: State };
const state: State = g.__aiCallAll ?? (g.__aiCallAll = { run: null, stopRequested: false });

export function getCallAllRun(): CallAllRun | null {
  return state.run;
}

export function startCallAll(orderNames: string[], startedBy: string | null): { ok: true; run: CallAllRun } | { ok: false; error: string } {
  if (state.run?.status === "running") return { ok: false, error: "A Call All run is already in progress" };
  const unique = [...new Set(orderNames.filter((o) => typeof o === "string" && o.length > 0))];
  if (unique.length === 0) return { ok: false, error: "No orders to call" };
  state.stopRequested = false;
  state.run = {
    id: `${Date.now()}`,
    status: "running",
    startedAt: new Date().toISOString(),
    endedAt: null,
    startedBy,
    orderNames: unique,
    done: 0,
    placed: 0,
    skipped: [],
    current: null,
    stopReason: null,
  };
  const run = state.run;
  loop(run).catch((err) => {
    console.error("[ai-calling] Call All crashed:", err);
    finish(run, "failed", `Crashed: ${err instanceof Error ? err.message : String(err)}`);
  });
  return { ok: true, run };
}

export function stopCallAll(): boolean {
  if (state.run?.status !== "running") return false;
  state.stopRequested = true;
  return true;
}

function finish(run: CallAllRun, status: CallAllRun["status"], reason: string | null) {
  run.status = status;
  run.stopReason = reason;
  run.current = null;
  run.endedAt = new Date().toISOString();
}

async function loop(run: CallAllRun) {
  for (const orderName of run.orderNames) {
    if (state.stopRequested) return finish(run, "stopped", "Stopped by user");
    run.current = orderName;
    let result = await triggerAiConfirmationCall(orderName);
    for (let tries = 0; !result.ok && result.reason === "agent_busy" && tries < BUSY_MAX_TRIES; tries++) {
      if (state.stopRequested) return finish(run, "stopped", "Stopped by user");
      await new Promise((r) => setTimeout(r, BUSY_RETRY_MS));
      result = await triggerAiConfirmationCall(orderName);
    }
    if (!result.ok && (result.reason === "agent_unavailable" || result.reason === "db_unavailable" || result.reason === "module_disabled")) {
      // OpenAI unusable, the DB can't record calls, or the kill switch was
      // flipped: stop instead of working through the list.
      return finish(run, "failed", `Stopped after ${run.done} of ${run.orderNames.length}: ${result.error}`);
    }
    if (result.ok) run.placed++;
    else run.skipped.push({ orderName, error: result.error ?? result.reason ?? "failed" });
    run.done++;
  }
  finish(run, "finished", null);
}

// Latest call result per order of this run, counted by outcome. Read from the
// audit log so it reflects what the webhook actually recorded.
export async function callAllOutcomes(run: CallAllRun): Promise<Record<string, number>> {
  const logs = await getDb(VOICE_AGENT_BRAND).voiceAgentLog.findMany({
    where: {
      brand: VOICE_AGENT_BRAND,
      endpoint: { in: [...CALL_RESULT_ENDPOINTS] },
      orderId: { in: run.orderNames },
      createdAt: { gte: new Date(run.startedAt) },
    },
    select: { orderId: true, outcome: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const latest = new Map<string, string>();
  for (const l of logs) if (l.orderId) latest.set(l.orderId, l.outcome ?? "no_outcome");
  const counts: Record<string, number> = {};
  for (const o of latest.values()) counts[o] = (counts[o] ?? 0) + 1;
  return counts;
}
