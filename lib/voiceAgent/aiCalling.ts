// "AI Calling" module (Zyvor-only) — shared helpers for the up-to-5-attempt
// AI confirmation-call system, layered on top of (and independent from) the
// existing 2-slot OrderCall (1st/2nd Call) mechanism staff use manually. See
// CLAUDE.md's AI Calling section for the full design/rationale.
import { getDb } from "@/lib/db";
import { cancelShipmentForBrand } from "@/app/api/shipmozo/shipment-cancel";
import { triggerZyvorCall } from "./triggerCall";
import { MAX_AI_CALL_ATTEMPTS, MAX_AI_CALLS_PER_DAY, isAiConfirmed, isAiCancelled, formatAiCallLabel } from "./aiCallingShared";

const CANCELLABLE_STATUSES = new Set(["new_order", "pickup_scheduled"]);

export const VOICE_AGENT_BRAND = "zyvor" as const;
export { MAX_AI_CALL_ATTEMPTS, MAX_AI_CALLS_PER_DAY, isAiConfirmed, isAiCancelled, formatAiCallLabel };

// Raw outcome values, same 5-way vocabulary sarvam-webhook already uses for
// the OrderCall system (lib/voiceAgent/callOutcome.ts's RawOutcome) — reused
// here so a webhook payload maps into either system with the same values.
export type AiRawOutcome = "confirmed" | "cancelled" | "unclear" | "wrong_person" | "not_reachable";

// Terminal outcome values stored on AiCallOrder.outcome. "exhausted" is
// distinct from "cancelled" so the audit trail can tell "customer said
// cancel" apart from "5 no-answers, auto-cancelled" — both count as a
// cancel signal for the unified confirmation logic (isAiCancelled above).
export type AiCallOutcome = "confirmed" | "cancelled" | "exhausted" | "wrong_person";

// India is a single timezone (no DST) — a fixed +5:30 offset is exact, not
// an approximation. Used to bucket "today" for the 2-dials-per-day cap so a
// UTC midnight rollover (5:30am IST) doesn't reset the counter mid-shift.
export function getIstDateBucket(d: Date = new Date()): string {
  const ist = new Date(d.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

// Resets callsToday to 0 if dateBucket has rolled over to a new IST day —
// call before checking/incrementing the daily cap, never trust a stale
// callsToday from a previous day.
function rollDailyBucket(row: { callsToday: number; dateBucket: string | null }): { callsToday: number; dateBucket: string } {
  const today = getIstDateBucket();
  if (row.dateBucket === today) return { callsToday: row.callsToday, dateBucket: today };
  return { callsToday: 0, dateBucket: today };
}

export interface AiCallEligibility {
  eligible: boolean;
  reason?: "already_terminal" | "attempts_exhausted" | "daily_cap_reached";
  row: { attempts: number; callsToday: number; dateBucket: string | null; outcome: string | null } | null;
}

// Single source of truth for "can we dial this order right now" — used by
// both the per-row manual Call button and the bulk Call All sequencer, so
// they can never disagree about the daily cap or attempt ceiling.
export async function checkAiCallEligibility(orderName: string): Promise<AiCallEligibility> {
  const db = getDb(VOICE_AGENT_BRAND);
  const row = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  if (!row) return { eligible: true, row: null };
  if (row.outcome) return { eligible: false, reason: "already_terminal", row };
  if (row.attempts >= MAX_AI_CALL_ATTEMPTS) return { eligible: false, reason: "attempts_exhausted", row };
  const { callsToday } = rollDailyBucket(row);
  if (callsToday >= MAX_AI_CALLS_PER_DAY) return { eligible: false, reason: "daily_cap_reached", row };
  return { eligible: true, row };
}

// Records a dial attempt (increments callsToday, stamps lastCalledAt/attemptId)
// — called right after triggerZyvorCall succeeds, BEFORE the outcome is known.
// Creates the AiCallOrder row on first dial.
export async function recordAiCallDialed(orderName: string, attemptId: string): Promise<void> {
  const db = getDb(VOICE_AGENT_BRAND);
  const existing = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  const { callsToday, dateBucket } = rollDailyBucket(existing ?? { callsToday: 0, dateBucket: null });
  await db.aiCallOrder.upsert({
    where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
    create: { brand: VOICE_AGENT_BRAND, orderName, callsToday: 1, dateBucket, lastCalledAt: new Date(), lastAttemptId: attemptId },
    update: { callsToday: callsToday + 1, dateBucket, lastCalledAt: new Date(), lastAttemptId: attemptId },
  });
}

export interface ApplyAiCallOutcomeResult {
  outcome: AiCallOutcome | null; // null when still in-progress (not_reachable/unclear, attempts remain)
  attempts: number;
  autoCancelled: boolean;
  autoCancelError: string | null;
  needsManualReview: boolean;
}

type ShipmentLike = { id: number; status: string } | null;

// Non-destructive: prepends to any existing staff note rather than
// overwriting it — same technique cancel-order/route.ts and
// callOutcome.ts's applyCallOutcome already use for their own flag comments.
async function flagOrderComment(orderName: string, line: string): Promise<void> {
  const db = getDb(VOICE_AGENT_BRAND);
  const existing = await db.orderComment.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  const newComment = existing?.comment ? `${line}\n\n${existing.comment}` : line;
  await db.orderComment.upsert({
    where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
    create: { brand: VOICE_AGENT_BRAND, orderName, comment: newComment, updatedBy: "ai_calling" },
    update: { comment: newComment, updatedBy: "ai_calling" },
  });
}

// Called from sarvam-webhook when the triggering call was an AI-Calling-queue
// dial (identified by an existing AiCallOrder row with a matching
// lastAttemptId — see sarvam-webhook's routing). Applies the retry/terminal
// state machine documented in CLAUDE.md's AI Calling section:
//   confirmed      -> terminal, drops off queue, writes directly — no review
//                     step. Already unconditional (isAutoConfirmed() picks
//                     up any aiCall.outcome === "confirmed" immediately).
//   cancelled      -> terminal, drops off queue. REAL cancel, no review step
//                     — changed 2026-09-16 (was flag-only in the original
//                     Phase 2 build); the user decided direct action on a
//                     customer's own stated outcome is the entire point of
//                     the automation, not a narrower "only exhaustion
//                     auto-cancels" carve-out. Reuses the exact same guarded
//                     cancelShipmentForBrand path + CANCELLABLE_STATUSES gate
//                     as the exhaustion branch below. Still does NOT touch
//                     OrderCall's 2nd-Call slot — that stays the SEPARATE
//                     manual staff-calling system's own state (Phase 1's "no
//                     shared counters" design), unrelated to which real
//                     cancel path fires.
//   wrong_person   -> terminal, drops off queue, flagged for manual review —
//                     UNCHANGED, still never auto-cancels. NOT counted as
//                     cancelled (a wrong number is not evidence the order
//                     itself is unwanted; auto-cancelling on a possible
//                     misdial is worse than leaving it to a human)
//   unclear        -> treated as not_reachable: increments attempts, stays
//                     in queue (the agent didn't get a usable answer this
//                     time, not evidence of a real negative signal)
//   not_reachable  -> increments attempts; at MAX_AI_CALL_ATTEMPTS, this IS a
//                     real auto-cancel (same guarded path as customer-said-
//                     cancel above) since the user explicitly asked for
//                     exhaustion to auto-cancel too
export async function applyAiCallOutcome(orderName: string, shipment: ShipmentLike, raw: AiRawOutcome): Promise<ApplyAiCallOutcomeResult> {
  const db = getDb(VOICE_AGENT_BRAND);
  const row = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  const attempts = row?.attempts ?? 0;

  if (raw === "confirmed" || raw === "wrong_person") {
    const outcome: AiCallOutcome = raw;
    await db.aiCallOrder.upsert({
      where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
      create: { brand: VOICE_AGENT_BRAND, orderName, attempts: attempts + 1, outcome, outcomeAttempt: attempts + 1 },
      update: { attempts: attempts + 1, outcome, outcomeAttempt: attempts + 1 },
    });
    if (outcome === "wrong_person") {
      await flagOrderComment(orderName, `🤖 AI Call: reached the wrong person (call ${attempts + 1}) — ${new Date().toISOString()}. Needs staff review.`);
    }
    return { outcome, attempts: attempts + 1, autoCancelled: false, autoCancelError: null, needsManualReview: outcome === "wrong_person" };
  }

  if (raw === "cancelled") {
    await db.aiCallOrder.upsert({
      where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
      create: { brand: VOICE_AGENT_BRAND, orderName, attempts: attempts + 1, outcome: "cancelled", outcomeAttempt: attempts + 1 },
      update: { attempts: attempts + 1, outcome: "cancelled", outcomeAttempt: attempts + 1 },
    });
    let autoCancelled = false;
    let autoCancelError: string | null = null;
    if (shipment && CANCELLABLE_STATUSES.has(shipment.status)) {
      const cancelResult = await cancelShipmentForBrand(VOICE_AGENT_BRAND, shipment.id, true);
      autoCancelled = cancelResult.body.ok === true;
      if (!autoCancelled) autoCancelError = cancelResult.body.error ?? "Cancel failed";
    } else {
      autoCancelError = shipment ? `Shipment status "${shipment.status}" not cancellable` : "No shipment record found to cancel";
    }
    await flagOrderComment(orderName, `🤖 AI Call: customer requested cancellation (call ${attempts + 1}) — ${new Date().toISOString()}. ${autoCancelled ? "Order cancelled." : `Cancel failed (${autoCancelError}) — needs staff review.`}`);
    return { outcome: "cancelled", attempts: attempts + 1, autoCancelled, autoCancelError, needsManualReview: !autoCancelled };
  }

  // unclear | not_reachable: increment attempts, stay in queue unless this
  // exhausts the budget.
  const nextAttempts = attempts + 1;
  const exhausted = nextAttempts >= MAX_AI_CALL_ATTEMPTS;
  await db.aiCallOrder.upsert({
    where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
    create: { brand: VOICE_AGENT_BRAND, orderName, attempts: nextAttempts, outcome: exhausted ? "exhausted" : null, outcomeAttempt: exhausted ? nextAttempts : null },
    update: { attempts: nextAttempts, outcome: exhausted ? "exhausted" : null, outcomeAttempt: exhausted ? nextAttempts : null },
  });

  if (!exhausted) {
    return { outcome: null, attempts: nextAttempts, autoCancelled: false, autoCancelError: null, needsManualReview: false };
  }

  // Exhausted the 5-attempt budget — real auto-cancel, same guarded path
  // call-outcome's escalation uses.
  let autoCancelled = false;
  let autoCancelError: string | null = null;
  if (shipment && CANCELLABLE_STATUSES.has(shipment.status)) {
    const cancelResult = await cancelShipmentForBrand(VOICE_AGENT_BRAND, shipment.id, true);
    autoCancelled = cancelResult.body.ok === true;
    if (!autoCancelled) autoCancelError = cancelResult.body.error ?? "Cancel failed";
  } else {
    autoCancelError = shipment ? `Shipment status "${shipment.status}" not cancellable` : "No shipment record found to cancel";
  }
  await flagOrderComment(orderName, `🤖 AI Call: exhausted ${MAX_AI_CALL_ATTEMPTS}/${MAX_AI_CALL_ATTEMPTS} attempts, all not reachable — ${new Date().toISOString()}. ${autoCancelled ? "Order auto-cancelled." : `Auto-cancel failed (${autoCancelError}) — needs staff review.`}`);
  return { outcome: "exhausted", attempts: nextAttempts, autoCancelled, autoCancelError, needsManualReview: !autoCancelled };
}

// Store-wide kill switch (Setting "zyvor:ai_calling_enabled", mainDb) —
// checked by the trigger endpoints (single + bulk) before placing a real
// call, so disabling the module actually stops calls, not just hides the
// nav link (see app/api/ai-calling/settings/route.ts).
export async function isAiCallingEnabled(): Promise<boolean> {
  const { mainDb } = await import("@/lib/db");
  const row = await mainDb.setting.findUnique({ where: { key: "zyvor:ai_calling_enabled" } });
  return row?.value === "true";
}

export interface AiCallableOrderRow {
  orderName: string;
  customerName: string | null;
  phone: string | null;
  lineItems: { title: string; quantity: number }[];
  codAmount: number | null;
  attempts: number;
  lastOutcome: string | null;
  lastCalledAt: Date | null;
}

function parseLineItemsForAiCalling(raw: string): { title: string; quantity: number }[] {
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.map((li) => ({ title: String(li.title ?? "Item"), quantity: Number(li.quantity ?? 1) })) : [];
  } catch {
    return [];
  }
}

// The AI Calling module's main table: orders NOT confirmed by any signal,
// NOT cancelled by any signal (incl. WhatsApp/GoKwik tags and a manually-set
// OrderCall "Order Cancel"), with fewer than MAX_AI_CALL_ATTEMPTS lifetime
// attempts, AND no existing terminal AiCallOrder outcome at all (this last
// check is what actually drops a wrong_person-flagged order off the list —
// wrong_person isn't "confirmed" or "cancelled" but is still terminal, see
// applyAiCallOutcome's design-decision comment above). Scoped to
// status="new_order" shipments, same universe the existing "New Orders"
// Shipping-tab filter and Confirmed Shipment queue both draw from.
export async function getAiCallableOrders(): Promise<AiCallableOrderRow[]> {
  const db = getDb(VOICE_AGENT_BRAND);
  const shipments = await db.shipment.findMany({
    where: { brand: VOICE_AGENT_BRAND, provider: "shipmozo", status: "new_order" },
    orderBy: { orderDate: "desc" },
  });
  const names = shipments.map((s) => s.shopifyOrderName).filter((n): n is string => Boolean(n));
  if (!names.length) return [];

  const [orders, calls, aiCalls] = await Promise.all([
    db.order.findMany({ where: { name: { in: names } }, select: { name: true, customerName: true, phone: true, tags: true, lineItems: true } }),
    db.orderCall.findMany({ where: { brand: VOICE_AGENT_BRAND, orderName: { in: names } } }),
    db.aiCallOrder.findMany({ where: { brand: VOICE_AGENT_BRAND, orderName: { in: names } } }),
  ]);
  const orderMap = new Map(orders.map((o) => [o.name, o]));
  const callMap = new Map<string, { call1?: string; call2?: string }>();
  for (const c of calls) {
    const entry = callMap.get(c.orderName) ?? {};
    if (c.callNumber === 1) entry.call1 = c.outcome; else entry.call2 = c.outcome;
    callMap.set(c.orderName, entry);
  }
  const aiCallMap = new Map(aiCalls.map((a) => [a.orderName, a]));

  const result: AiCallableOrderRow[] = [];
  for (const s of shipments) {
    if (!s.shopifyOrderName) continue;
    const o = orderMap.get(s.shopifyOrderName);
    if (!o) continue;
    let tags: string[] = [];
    try { const parsed = JSON.parse(o.tags); if (Array.isArray(parsed)) tags = parsed; } catch { /* malformed */ }
    const call = callMap.get(s.shopifyOrderName);
    const aiCall = aiCallMap.get(s.shopifyOrderName);
    const aiOutcome = aiCall?.outcome ?? null;
    const aiAttempts = aiCall?.attempts ?? 0;

    const confirmed = tags.includes("COD_CONFIRMED") || call?.call1 === "ORDER_CONFIRMED" || call?.call2 === "ORDER_CONFIRMED" || s.paymentType === "PREPAID" || tags.includes("PPCOD") || isAiConfirmed(aiOutcome);
    const cancelledByOtherSignal = tags.includes("COD_CANCELLED") || call?.call1 === "ORDER_CANCEL" || call?.call2 === "ORDER_CANCEL";
    const aiTerminal = aiOutcome !== null; // confirmed/cancelled/exhausted/wrong_person all drop off the list
    const attemptsExhausted = aiAttempts >= MAX_AI_CALL_ATTEMPTS;

    if (confirmed || cancelledByOtherSignal || aiTerminal || attemptsExhausted) continue;

    result.push({
      orderName: s.shopifyOrderName,
      customerName: o.customerName,
      phone: o.phone,
      lineItems: parseLineItemsForAiCalling(o.lineItems),
      codAmount: s.codAmount,
      attempts: aiAttempts,
      lastOutcome: aiOutcome,
      lastCalledAt: aiCall?.lastCalledAt ?? null,
    });
  }
  return result;
}

export interface TriggerAiCallResult {
  ok: boolean;
  attemptId?: string;
  error?: string;
  reason?: "already_terminal" | "attempts_exhausted" | "daily_cap_reached" | "module_disabled";
}

// Single entry point for both the per-row manual "Call" button and the bulk
// "Call All" sequencer — checks the module's own kill switch + eligibility,
// reuses the existing Sarvam Instant Outbound trigger
// (lib/voiceAgent/triggerCall.ts's triggerZyvorCall(), same function ad-hoc
// test calls have used all along), then records the dial
// (callsToday/lastAttemptId) so eligibility and the webhook-routing match
// (see sarvam-webhook's routing) both see it. Never throws — mirrors
// triggerZyvorCall's own contract.
export async function triggerAiConfirmationCall(orderName: string): Promise<TriggerAiCallResult> {
  if (!(await isAiCallingEnabled())) return { ok: false, error: "AI Calling module is disabled", reason: "module_disabled" };

  const eligibility = await checkAiCallEligibility(orderName);
  if (!eligibility.eligible) return { ok: false, error: `Not eligible: ${eligibility.reason}`, reason: eligibility.reason };

  const result = await triggerZyvorCall(orderName);
  if (!result.ok || !result.attemptId) return { ok: false, error: result.error ?? "triggerZyvorCall failed" };

  await recordAiCallDialed(orderName, result.attemptId);
  return { ok: true, attemptId: result.attemptId };
}

// Manual override from the detail drawer — staff directly sets a terminal
// outcome without a real call outcome behind it (e.g. they confirmed by some
// other channel, or want to give up and cancel). Same terminal-state shape as
// applyAiCallOutcome's confirmed/cancelled branch, so both paths feed the
// same unified confirmation logic identically.
export async function setAiCallManualOverride(orderName: string, outcome: "confirmed" | "cancelled", actor: string | null): Promise<void> {
  const db = getDb(VOICE_AGENT_BRAND);
  const row = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  const attempts = row?.attempts ?? 0;
  await db.aiCallOrder.upsert({
    where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
    create: { brand: VOICE_AGENT_BRAND, orderName, attempts, outcome, outcomeAttempt: attempts, lastAttemptId: actor ? `manual:${actor}` : "manual" },
    update: { outcome, outcomeAttempt: attempts, lastAttemptId: actor ? `manual:${actor}` : "manual" },
  });
}
