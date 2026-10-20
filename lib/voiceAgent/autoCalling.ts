import { getDb, mainDb } from "@/lib/db";
import { listNdrOrders } from "@/app/api/shipmozo/ndr";
import { getAiCallableOrders, triggerAiConfirmationCall, flagOrderComment, VOICE_AGENT_BRAND } from "./aiCalling";
import { triggerNdrCall } from "./ndrCalling";
import { writeWithRetry } from "./dbGuard";

// Scheduled auto-calling (2026-10-17, owner request). Replaces staff pressing
// Call All by hand for both queues:
//   - COD confirmation (AI Calling module): orders in getAiCallableOrders().
//   - NDR re-delivery (Shipping > NDR): orders in the NDR list that have no
//     agreed re-delivery or refusal yet.
// COD: only orders up to MAX_COD_ORDER_AGE_DAYS old, and not orders staff
// excluded on the AI Calling page. NDR (owner, 2026-10-20): no age or call
// limit; every order in the NDR list is called each slot until it is
// delivered or leaves the list, except the skips in ndrCandidates().
// Calls go out in fixed IST slots, because customers pick up most after work
// hours (owner): 11:00, 17:00, 19:00, 21:00. Each slot dials an order at most
// once. A COD order gets at most MAX_AUTO_CALLS scheduled calls over at most
// MAX_AUTO_DAYS; then it is flagged in its order comment and left to staff.
// Manual calls are not counted and still work.
//
// scripts/auto-calling-cron.mjs hits /api/internal/auto-calling every 5 min.
// Each tick starts a run here when a slot window is open and no run is
// going. The run lives in the dashboard process like Call All
// (aiCallAllRunner.ts): a restart ends it, and the next tick picks up the
// orders this slot has not dialled yet.

export const AUTO_CALL_SLOTS = [
  // start/end are IST minutes since midnight. No new dial after end.
  { hour: 11, start: 11 * 60, end: 12 * 60 + 30 },
  { hour: 17, start: 17 * 60, end: 18 * 60 + 45 },
  { hour: 19, start: 19 * 60, end: 20 * 60 + 45 },
  { hour: 21, start: 21 * 60, end: 21 * 60 + 45 },
] as const;
export const MAX_AUTO_CALLS = 6;
export const MAX_AUTO_DAYS = 2;
// Skip an order called (by hand or schedule) less than this long ago.
const MIN_GAP_MS = 60 * 60_000;
const BUSY_RETRY_MS = 15_000;
const BETWEEN_DIALS_MS = 2_000;

// Only fairly fresh COD orders are auto-called. An unconfirmed COD order
// older than this is stale (staff cancel or chase it by hand). On 2026-10-17,
// 19 of 36 queued COD orders were over 8 days old and already called by hand.
export const MAX_COD_ORDER_AGE_DAYS = 6; // 3 -> 6 on 2026-10-20 (owner)

// Orders staff untick on the AI Calling page. Scheduled calls skip them too.
export const AUTO_EXCLUDED_KEY = "zyvor:ai_calling_excluded";

export const AUTO_COD_KEY = "zyvor:auto_call_cod_enabled";
export const AUTO_NDR_KEY = "zyvor:auto_call_ndr_enabled";

export type AutoQueue = "cod" | "ndr";

export interface AutoCallRun {
  slot: string;
  status: "running" | "finished" | "stopped" | "failed";
  startedAt: string;
  endedAt: string | null;
  targets: { queue: AutoQueue; orderName: string }[];
  done: number;
  placed: { cod: number; ndr: number };
  skipped: { queue: AutoQueue; orderName: string; error: string }[];
  limitReached: { queue: AutoQueue; orderName: string }[];
  current: string | null;
  stopReason: string | null;
}

// tried: orders already attempted in this slot, placed or not, so a failed
// dial (no phone, courier refused, agent error) is not retried every tick.
type State = { run: AutoCallRun | null; tried: { slot: string; keys: Set<string> } };
const g = globalThis as unknown as { __autoCalling?: State };
const state: State = g.__autoCalling ?? (g.__autoCalling = { run: null, tried: { slot: "", keys: new Set() } });

export function getAutoCallRun(): AutoCallRun | null {
  return state.run;
}

function istNow(): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

// The slot whose window is open right now, e.g. "2026-10-17@17", or null.
export function currentSlot(): string | null {
  const { date, minutes } = istNow();
  const slot = AUTO_CALL_SLOTS.find((s) => minutes >= s.start && minutes < s.end);
  return slot ? `${date}@${slot.hour}` : null;
}

export async function getAutoCallSettings(): Promise<{ cod: boolean; ndr: boolean }> {
  const rows = await mainDb.setting.findMany({ where: { key: { in: [AUTO_COD_KEY, AUTO_NDR_KEY] } } });
  const on = (k: string) => rows.find((r) => r.key === k)?.value === "true";
  return { cod: on(AUTO_COD_KEY), ndr: on(AUTO_NDR_KEY) };
}

type AutoFields = { autoCalls: number; firstAutoCallAt: Date | null; lastAutoSlot: string | null; autoStoppedAt: Date | null; lastCalledAt: Date | null };

// Why this order must not be auto-dialled in this slot, or null if it may be.
// "limit" means a COD order has used up its scheduled calls (NDR has none).
function blockReason(queue: AutoQueue, row: AutoFields | undefined, slot: string): "limit" | "slot" | "gap" | null {
  if (!row) return null;
  const tooOld = row.firstAutoCallAt && Date.now() - row.firstAutoCallAt.getTime() > MAX_AUTO_DAYS * 86_400_000;
  if (queue === "cod" && (row.autoCalls >= MAX_AUTO_CALLS || tooOld)) return "limit";
  if (row.lastAutoSlot === slot) return "slot";
  if (row.lastCalledAt && Date.now() - row.lastCalledAt.getTime() < MIN_GAP_MS) return "gap";
  return null;
}

const AUTO_SELECT = { orderName: true, autoCalls: true, firstAutoCallAt: true, lastAutoSlot: true, autoStoppedAt: true, lastCalledAt: true } as const;

export async function getExcludedOrders(): Promise<string[]> {
  const row = await mainDb.setting.findUnique({ where: { key: AUTO_EXCLUDED_KEY } });
  if (!row?.value) return [];
  const parsed = JSON.parse(row.value);
  if (!Array.isArray(parsed)) throw new Error(`Setting ${AUTO_EXCLUDED_KEY} is not a JSON array`);
  return parsed.filter((x): x is string => typeof x === "string");
}

const ageCutoff = (days: number) => Date.now() - days * 86_400_000;

async function codCandidates(): Promise<string[]> {
  const [orders, excluded] = await Promise.all([getAiCallableOrders(), getExcludedOrders()]);
  const names = orders.map((o) => o.orderName).filter((n) => !excluded.includes(n));
  if (names.length === 0) return [];
  const fresh = await getDb(VOICE_AGENT_BRAND).shipment.findMany({
    where: { brand: VOICE_AGENT_BRAND, provider: "shipmozo", shopifyOrderName: { in: names }, orderDate: { gte: new Date(ageCutoff(MAX_COD_ORDER_AGE_DAYS)) } },
    select: { shopifyOrderName: true },
  });
  const freshSet = new Set(fresh.map((s) => s.shopifyOrderName));
  return names.filter((n) => freshSet.has(n));
}

async function ndrCandidates(): Promise<string[]> {
  const list = await listNdrOrders({ store: VOICE_AGENT_BRAND });
  if (!list.ok) throw new Error(`NDR list unavailable: ${list.error ?? "unknown error"}`);
  return list.orders
    .filter((o) => {
      if (!o.order) return false;
      // Same skips as the NDR tab's Call All (owner, 2026-10-20): AI result
      // Re-delivery agreed (incl. Agreed — confirm day/time) or Customer
      // refused, and the manual Call Confirmed / Refused on Call badges (an AI
      // agree/refuse also sets ndrCallOutcome). Everyone else is called,
      // Wrong person included. triggerNdrCall() also skips courier-refused and
      // "Maximum attempts reached" orders (skipCourierRefused).
      if (o.ndrCallOutcome === "CALL_CONFIRMED" || o.ndrCallOutcome === "REFUSED_ON_CALL") return false;
      const outcome = o.aiCall?.outcome;
      return !(outcome === "reattempt" || outcome === "refused");
    })
    .map((o) => o.order as string);
}

async function autoRows(queue: AutoQueue, names: string[]): Promise<Map<string, AutoFields>> {
  const db = getDb(VOICE_AGENT_BRAND);
  const where = { brand: VOICE_AGENT_BRAND, orderName: { in: names } };
  const rows = queue === "cod"
    ? await db.aiCallOrder.findMany({ where, select: AUTO_SELECT })
    : await db.ndrAiCall.findMany({ where, select: AUTO_SELECT });
  return new Map(rows.map((r) => [r.orderName, r]));
}

// Orders this slot should dial. Orders that just ran out of scheduled calls
// are flagged once (autoStoppedAt + order comment) and returned separately.
async function pickTargets(queue: AutoQueue, slot: string): Promise<{ dial: string[]; limitReached: string[] }> {
  const names = queue === "cod" ? await codCandidates() : await ndrCandidates();
  if (names.length === 0) return { dial: [], limitReached: [] };
  const rows = await autoRows(queue, names);
  const dial: string[] = [];
  const limitReached: string[] = [];
  for (const name of names) {
    const row = rows.get(name);
    const reason = blockReason(queue, row, slot);
    if (reason === null && !state.tried.keys.has(`${queue}:${name}`)) dial.push(name);
    else if (reason === "limit" && !row!.autoStoppedAt) limitReached.push(name);
  }
  for (const name of limitReached) await markLimitReached(queue, name);
  // A slot may close before the queue is done (one call at a time), so the
  // orders with the fewest scheduled calls, then the longest wait, go first.
  const key = (n: string) => [rows.get(n)?.autoCalls ?? 0, rows.get(n)?.lastCalledAt?.getTime() ?? 0];
  dial.sort((a, b) => key(a)[0] - key(b)[0] || key(a)[1] - key(b)[1]);
  return { dial, limitReached };
}

async function markLimitReached(queue: AutoQueue, orderName: string): Promise<void> {
  const db = getDb(VOICE_AGENT_BRAND);
  const where = { brand: VOICE_AGENT_BRAND, orderName };
  const data = { autoStoppedAt: new Date() };
  await writeWithRetry(() => (queue === "cod" ? db.aiCallOrder.updateMany({ where, data }) : db.ndrAiCall.updateMany({ where, data })));
  const what = queue === "cod" ? "COD confirmation" : "NDR re-delivery";
  await flagOrderComment(orderName, `[Auto-calling] ${what}: no result after ${MAX_AUTO_CALLS} scheduled calls / ${MAX_AUTO_DAYS} days, scheduled calls stopped. Call by hand if needed.`);
}

async function recordAutoDial(queue: AutoQueue, orderName: string, slot: string): Promise<void> {
  const db = getDb(VOICE_AGENT_BRAND);
  const where = { brand: VOICE_AGENT_BRAND, orderName };
  const data = { autoCalls: { increment: 1 }, lastAutoSlot: slot };
  const first = { firstAutoCallAt: new Date() };
  await writeWithRetry(async () => {
    if (queue === "cod") {
      await db.aiCallOrder.updateMany({ where, data });
      await db.aiCallOrder.updateMany({ where: { ...where, firstAutoCallAt: null }, data: first });
    } else {
      await db.ndrAiCall.updateMany({ where, data });
      await db.ndrAiCall.updateMany({ where: { ...where, firstAutoCallAt: null }, data: first });
    }
  });
}

// One cron tick. Starts a run when a slot is open, a queue is switched on and
// no run is going. Never waits for the calls themselves.
export async function autoCallTick(): Promise<Record<string, unknown>> {
  if (state.run?.status === "running") return { action: "running", slot: state.run.slot, done: state.run.done, total: state.run.targets.length };
  const slot = currentSlot();
  if (!slot) return { action: "outside_slots" };
  const settings = await getAutoCallSettings();
  if (!settings.cod && !settings.ndr) return { action: "disabled", slot };
  if (state.tried.slot !== slot) state.tried = { slot, keys: new Set() };

  const targets: AutoCallRun["targets"] = [];
  const limitReached: AutoCallRun["limitReached"] = [];
  const errors: string[] = [];
  // COD first: an unconfirmed order cannot ship until it is confirmed.
  for (const queue of ["cod", "ndr"] as const) {
    if (!settings[queue]) continue;
    try {
      const picked = await pickTargets(queue, slot);
      targets.push(...picked.dial.map((orderName) => ({ queue, orderName })));
      limitReached.push(...picked.limitReached.map((orderName) => ({ queue, orderName })));
    } catch (err) {
      errors.push(`${queue}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (targets.length === 0) return { action: "nothing_to_call", slot, limitReached: limitReached.length, errors };

  const run: AutoCallRun = {
    slot, status: "running", startedAt: new Date().toISOString(), endedAt: null, targets,
    done: 0, placed: { cod: 0, ndr: 0 }, skipped: [], limitReached, current: null, stopReason: null,
  };
  state.run = run;
  console.log(`[auto-calling] ${slot}: starting ${targets.length} calls (cod=${targets.filter((t) => t.queue === "cod").length}, ndr=${targets.filter((t) => t.queue === "ndr").length})`);
  loop(run).catch((err) => {
    console.error("[auto-calling] run crashed:", err);
    finish(run, "failed", `Crashed: ${err instanceof Error ? err.message : String(err)}`);
  });
  return { action: "started", slot, cod: run.targets.filter((t) => t.queue === "cod").length, ndr: run.targets.filter((t) => t.queue === "ndr").length, limitReached: limitReached.length, errors };
}

function finish(run: AutoCallRun, status: AutoCallRun["status"], reason: string | null) {
  run.status = status;
  run.stopReason = reason;
  run.current = null;
  run.endedAt = new Date().toISOString();
  console.log(`[auto-calling] ${run.slot}: ${status} — placed cod=${run.placed.cod} ndr=${run.placed.ndr}, skipped=${run.skipped.length}${reason ? `, ${reason}` : ""}`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function loop(run: AutoCallRun) {
  let codDisabled = false;
  for (const t of run.targets) {
    if (currentSlot() !== run.slot) return finish(run, "stopped", `Slot window closed after ${run.done} of ${run.targets.length}`);
    const settings = await getAutoCallSettings();
    if (!settings[t.queue] || (t.queue === "cod" && codDisabled)) {
      run.skipped.push({ ...t, error: "auto-calling switched off" });
      run.done++;
      continue;
    }
    run.current = t.orderName;
    state.tried.keys.add(`${t.queue}:${t.orderName}`);

    // Re-check right before dialling: staff may have confirmed or called it
    // by hand since the run started.
    const rows = await autoRows(t.queue, [t.orderName]);
    const stillListed = t.queue === "cod" ? (await codCandidates()).includes(t.orderName) : true;
    const blocked = blockReason(t.queue, rows.get(t.orderName), run.slot);
    if (!stillListed || blocked) {
      run.skipped.push({ ...t, error: !stillListed ? "no longer needs a call" : `skipped (${blocked})` });
      run.done++;
      continue;
    }

    const dial = () => (t.queue === "cod" ? triggerAiConfirmationCall(t.orderName) : triggerNdrCall(t.orderName, { skipCourierRefused: true }));
    let result = await dial();
    while (!result.ok && result.reason === "agent_busy") {
      await sleep(BUSY_RETRY_MS);
      if (currentSlot() !== run.slot) return finish(run, "stopped", `Slot window closed after ${run.done} of ${run.targets.length} (agent busy)`);
      result = await dial();
    }
    if (!result.ok && (result.reason === "agent_unavailable" || result.reason === "db_unavailable")) {
      state.tried.keys.delete(`${t.queue}:${t.orderName}`); // nothing dialled, retry on a later tick
      return finish(run, "failed", `Stopped after ${run.done} of ${run.targets.length}: ${result.error}`);
    }
    if (!result.ok && result.reason === "module_disabled") codDisabled = true;

    if (result.ok) {
      run.placed[t.queue]++;
      await recordAutoDial(t.queue, t.orderName, run.slot);
    } else {
      run.skipped.push({ ...t, error: result.error ?? result.reason ?? "failed" });
    }
    run.done++;
    await sleep(BETWEEN_DIALS_MS);
  }
  finish(run, "finished", null);
}
