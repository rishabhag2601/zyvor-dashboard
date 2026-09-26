// "AI Calling" module (Zyvor-only) — shared helpers for the AI
// confirmation-call system, layered on top of (and independent from) the
// existing 2-slot OrderCall (1st/2nd Call) mechanism staff use manually.
// Unlimited dials/attempts (both caps removed 2026-09-22) — an order only
// leaves the queue on a customer-stated confirm/cancel, wrong_person, or a
// manual override. See CLAUDE.md's AI Calling section for the full design/rationale.
import { getDb } from "@/lib/db";
import { cancelShipmentForBrand } from "@/app/api/shipmozo/shipment-cancel";
import { triggerZyvorCall } from "./triggerCall";
import { dbWriteBlocked, writeWithRetry, DB_UNAVAILABLE_ERROR } from "./dbGuard";
import { normPhone } from "./orders";
import { MAX_AI_CALL_ATTEMPTS, MAX_AI_CALLS_PER_DAY, isAiConfirmed, isAiCancelled, isAiPendingReview, AI_CONFIRMED_PARTIAL, formatAiCallLabel } from "./aiCallingShared";

const CANCELLABLE_STATUSES = new Set(["new_order", "pickup_scheduled"]);

export const VOICE_AGENT_BRAND = "zyvor" as const;
export { MAX_AI_CALL_ATTEMPTS, MAX_AI_CALLS_PER_DAY, isAiConfirmed, isAiCancelled, isAiPendingReview, AI_CONFIRMED_PARTIAL, formatAiCallLabel };

// ── RTO-risk-based confirmation (2026-09-16) ────────────────────────────
// A customer is "risky" if ANY of their OTHER local orders (matched by
// normalized phone — same last-10-digits comparison used throughout, see
// ./orders's normPhone) currently sits in a status that's evidence of a
// delivery problem, either already realized or still in progress:
//   - RTO / failed / undelivered: "rto" (courier confirmed return), "return_
//     initiated" (staff-pushed return, same bucket sync-zyvor-return-
//     status.mjs already treats "rto"+"return_initiated" as one return set),
//     "undelivered" (a failed delivery attempt / NDR — precedes RTO, same
//     "NDR" bucket report/route.ts's STATUS_LABELS groups it under).
//   - Currently in transit (shipped, outcome not yet known): "pickup_
//     scheduled", "picked_up", "in_transit", "out_for_delivery" — an order
//     still moving toward the customer is exactly the situation where a
//     PAST return matters most (a live parcel could still turn into
//     another RTO), and even with no bad history yet, "shipped but not yet
//     resolved" is itself the in-transit half of the risk signal.
// "delivered"/"cancelled"/"pending"/"new_order" on another order are NOT
// risk signals (delivered = fine; cancelled/pending/new_order carry no
// delivery-outcome evidence either way).
//
// Known gap, disclosed not silently accepted: CLAUDE.md's RTO convention
// elsewhere in this app is passbook-first (WalletTransaction "Order RTO
// amount Deducted" rows are the source of truth — Shipment.status can lag
// or never catch up, see app/api/shipmozo/report/route.ts's own comment on
// this exact undercount). This risk check reads Shipment.status only, not
// the passbook, to keep the query cheap and synchronous with the webhook
// call — a small number of true RTOs whose local status never updated could
// be missed. Not fixed here; flagged for whoever revisits this.
const RTO_FAILED_STATUSES = new Set(["rto", "return_initiated", "undelivered"]);
const IN_TRANSIT_STATUSES = new Set(["pickup_scheduled", "picked_up", "in_transit", "out_for_delivery"]);

export interface CustomerRiskResult {
  risky: boolean;
  reason: string | null; // e.g. `#2885 is "in_transit"` — the OTHER order + status that tripped it, for the audit note
}

export async function assessCustomerRtoRisk(orderName: string, phone: string | null | undefined): Promise<CustomerRiskResult> {
  const target = normPhone(phone);
  if (!target) return { risky: false, reason: null }; // no phone to match on — can't find history, treat as new/unknown (not risky)

  const db = getDb(VOICE_AGENT_BRAND);
  const candidates = await db.order.findMany({
    where: { brand: VOICE_AGENT_BRAND, name: { not: orderName }, phone: { not: null } },
    select: { name: true, phone: true },
  });
  const matchNames = candidates.filter((o) => normPhone(o.phone) === target).map((o) => o.name);
  if (!matchNames.length) return { risky: false, reason: null }; // first-time buyer — no other orders at all

  const shipments = await db.shipment.findMany({
    where: { brand: VOICE_AGENT_BRAND, provider: "shipmozo", shopifyOrderName: { in: matchNames } },
    select: { shopifyOrderName: true, status: true },
  });
  for (const s of shipments) {
    if (RTO_FAILED_STATUSES.has(s.status) || IN_TRANSIT_STATUSES.has(s.status)) {
      return { risky: true, reason: `${s.shopifyOrderName ?? "?"} is "${s.status}"` };
    }
  }
  return { risky: false, reason: null }; // repeat customer, but every other order delivered clean
}

// Raw outcome values, same 5-way vocabulary sarvam-webhook already uses for
// the OrderCall system (lib/voiceAgent/callOutcome.ts's RawOutcome) — reused
// here so a webhook payload maps into either system with the same values.
export type AiRawOutcome = "confirmed" | "cancelled" | "unclear" | "wrong_person" | "not_reachable";

// Terminal outcome values stored on AiCallOrder.outcome. "exhausted" was the
// 5-attempt auto-cancel outcome — real historical rows still carry it, but
// it's no longer produced (attempt-limit auto-cancel removed 2026-09-22, see
// applyAiCallOutcome's not_reachable/unclear branch below). Kept in the type
// so isAiCancelled/formatAiCallLabel keep reading those old rows correctly.
export type AiCallOutcome = "confirmed" | "cancelled" | "exhausted" | "wrong_person" | typeof AI_CONFIRMED_PARTIAL;

export interface AiCallEligibility {
  eligible: boolean;
  reason?: "already_terminal";
  row: { attempts: number; outcome: string | null } | null;
}

// Single source of truth for "can we dial this order right now" — used by
// both the per-row manual Call button and the bulk Call All sequencer, so
// they can never disagree. Both caps removed 2026-09-22 (see
// aiCallingShared.ts's comment): the only thing that stops a dial now is an
// existing terminal outcome (confirmed/confirmed_partial/cancelled/
// wrong_person/exhausted-historical) — no daily cap, no attempt ceiling.
export async function checkAiCallEligibility(orderName: string): Promise<AiCallEligibility> {
  const db = getDb(VOICE_AGENT_BRAND);
  const row = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  if (!row) return { eligible: true, row: null };
  if (row.outcome) return { eligible: false, reason: "already_terminal", row };
  return { eligible: true, row };
}

// Records a dial attempt (stamps lastCalledAt/attemptId) — called right
// after triggerZyvorCall succeeds, BEFORE the outcome is known. Creates the
// AiCallOrder row on first dial. callsToday/dateBucket are no longer
// touched (daily cap removed 2026-09-22) — they stay at their schema
// defaults (0/null) forever now.
export async function recordAiCallDialed(orderName: string, attemptId: string): Promise<void> {
  const db = getDb(VOICE_AGENT_BRAND);
  await db.aiCallOrder.upsert({
    where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
    create: { brand: VOICE_AGENT_BRAND, orderName, lastCalledAt: new Date(), lastAttemptId: attemptId },
    update: { lastCalledAt: new Date(), lastAttemptId: attemptId },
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
export async function flagOrderComment(orderName: string, line: string): Promise<void> {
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
//   confirmed      -> terminal, drops off queue. FULL ship-it auto-confirm
//                     (isAutoConfirmed() picks up aiCall.outcome ===
//                     "confirmed" immediately) UNLESS assessCustomerRtoRisk()
//                     flags the customer as risky (any OTHER order of theirs,
//                     matched by phone, is RTO/failed/undelivered or
//                     currently in transit — see that function's own
//                     comment) — 2026-09-16 addition. A risky customer's
//                     confirm is instead stored as AI_CONFIRMED_PARTIAL:
//                     still terminal/drops off queue (the call succeeded,
//                     no need to keep dialing), but does NOT auto-confirm —
//                     only a display-only 1st-Call-confirmed override (see
//                     Shipping's CallButton forceReviewConfirmed), 2nd Call
//                     stays actionable so staff make the real call.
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
//   not_reachable  -> increments attempts, stays in queue. UNLIMITED —
//                     attempt-ceiling auto-cancel removed 2026-09-22, per
//                     explicit instruction; an order now only leaves the
//                     queue on a customer-stated confirm/cancel or a manual
//                     override, never from running out of attempts
export async function applyAiCallOutcome(orderName: string, shipment: ShipmentLike, raw: AiRawOutcome, phone?: string | null): Promise<ApplyAiCallOutcomeResult> {
  const db = getDb(VOICE_AGENT_BRAND);
  const row = await db.aiCallOrder.findUnique({ where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } } });
  const attempts = row?.attempts ?? 0;

  if (raw === "confirmed") {
    const risk = await assessCustomerRtoRisk(orderName, phone);
    const outcome: AiCallOutcome = risk.risky ? AI_CONFIRMED_PARTIAL : "confirmed";
    // A plain confirm also leaves a note (the risky one below always did), so
    // staff can open the call's transcript from Shipping's Comments column.
    if (!risk.risky) {
      await flagOrderComment(orderName, `🤖 AI Call: customer confirmed (call ${attempts + 1}) — ${new Date().toISOString()}. Order confirmed.`).catch(() => {});
    }
    await db.aiCallOrder.upsert({
      where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
      create: { brand: VOICE_AGENT_BRAND, orderName, attempts: attempts + 1, outcome, outcomeAttempt: attempts + 1 },
      update: { attempts: attempts + 1, outcome, outcomeAttempt: attempts + 1 },
    });
    if (outcome === AI_CONFIRMED_PARTIAL) {
      await flagOrderComment(orderName, `🤖 AI Call: customer confirmed (call ${attempts + 1}) — ${new Date().toISOString()}. Held for manual review: customer has a risky order history (${risk.reason}). Decide via the 2nd Call button.`);
    }
    return { outcome, attempts: attempts + 1, autoCancelled: false, autoCancelError: null, needsManualReview: outcome === AI_CONFIRMED_PARTIAL };
  }

  if (raw === "wrong_person") {
    const outcome: AiCallOutcome = raw;
    await db.aiCallOrder.upsert({
      where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
      create: { brand: VOICE_AGENT_BRAND, orderName, attempts: attempts + 1, outcome, outcomeAttempt: attempts + 1 },
      update: { attempts: attempts + 1, outcome, outcomeAttempt: attempts + 1 },
    });
    await flagOrderComment(orderName, `🤖 AI Call: reached the wrong person (call ${attempts + 1}) — ${new Date().toISOString()}. Needs staff review.`);
    return { outcome, attempts: attempts + 1, autoCancelled: false, autoCancelError: null, needsManualReview: true };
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

  // unclear | not_reachable: increment attempts, stay in queue. No exhaustion
  // ceiling anymore (removed 2026-09-22) — outcome stays null indefinitely
  // until a real confirm/cancel/wrong_person or a manual override resolves it.
  const nextAttempts = attempts + 1;
  await db.aiCallOrder.upsert({
    where: { brand_orderName: { brand: VOICE_AGENT_BRAND, orderName } },
    create: { brand: VOICE_AGENT_BRAND, orderName, attempts: nextAttempts },
    update: { attempts: nextAttempts },
  });
  return { outcome: null, attempts: nextAttempts, autoCancelled: false, autoCancelError: null, needsManualReview: false };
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
// OrderCall "Order Cancel"), AND no existing terminal AiCallOrder outcome at
// all (this is what actually drops a wrong_person-flagged order off the
// list — wrong_person isn't "confirmed" or "cancelled" but is still
// terminal, see applyAiCallOutcome's design-decision comment above). No
// attempts-based cutoff any more (removed 2026-09-22) — an order with any
// number of not_reachable/unclear attempts stays callable until a real
// confirm/cancel/wrong_person or a manual override. Scoped to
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
    const aiTerminal = aiOutcome !== null; // confirmed/cancelled/exhausted(historical)/wrong_person all drop off the list

    if (confirmed || cancelledByOtherSignal || aiTerminal) continue;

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
  reason?: "already_terminal" | "module_disabled" | "agent_busy" | "agent_unavailable" | "db_unavailable";
}

// Single entry point for both the per-row manual "Call" button and the bulk
// "Call All" sequencer — checks the module's own kill switch + eligibility,
// reuses the existing Sarvam Instant Outbound trigger
// (lib/voiceAgent/triggerCall.ts's triggerZyvorCall(), same function ad-hoc
// test calls have used all along), then records the dial (lastAttemptId) so
// eligibility and the webhook-routing match (see sarvam-webhook's routing)
// both see it. Never throws — mirrors
// triggerZyvorCall's own contract.
export async function triggerAiConfirmationCall(orderName: string): Promise<TriggerAiCallResult> {
  if (!(await isAiCallingEnabled())) return { ok: false, error: "AI Calling module is disabled", reason: "module_disabled" };

  const eligibility = await checkAiCallEligibility(orderName);
  if (!eligibility.eligible) return { ok: false, error: `Not eligible: ${eligibility.reason}`, reason: eligibility.reason };

  // Never dial when the call cannot be recorded (see dbGuard.ts): a result
  // whose lastAttemptId never landed is routed to the legacy OrderCall path.
  const blocked = await dbWriteBlocked(getDb(VOICE_AGENT_BRAND), "AiCallOrder");
  if (blocked) {
    console.error(`[ai-calling] ${orderName}: not dialled, zyvor.db not writable: ${blocked}`);
    return { ok: false, error: DB_UNAVAILABLE_ERROR, reason: "db_unavailable" };
  }

  const result = await triggerZyvorCall(orderName);
  if (!result.ok || !result.attemptId) return { ok: false, error: result.error ?? "triggerZyvorCall failed", reason: result.reason };

  try {
    await writeWithRetry(() => recordAiCallDialed(orderName, result.attemptId!));
  } catch (err) {
    console.error(`[ai-calling] ${orderName}: dialled (${result.attemptId}) but the dial could not be recorded: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, error: `${orderName} was dialled but the call could not be recorded (database busy or locked). Check its result by hand.`, reason: "db_unavailable" };
  }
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
