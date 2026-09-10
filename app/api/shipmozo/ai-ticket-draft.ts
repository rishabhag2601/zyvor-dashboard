// AI ticket-reply agent for Zyvor NDR support tickets — draft-and-approve
// only. Reads the ticket thread + order/NDR context, drafts a reply via
// lib/aiClient.ts, and stores it as an AiTicketDraft row for the user to
// review in TicketChatModal (app/[store]/shipping/page.tsx). Nothing here
// ever calls sendTicketComment — that only happens from the user's explicit
// Send click (app/api/shipmozo/ndr/ticket/comment/route.ts), which then
// calls recordDraftDecision below to log the outcome + grow the example
// library. See Part 3/4 of the build spec for the learning-loop design.
import type { StoreId } from "../../../lib/stores";
import { getDb } from "../../../lib/db";
import { callOpenAI } from "../../../lib/aiClient";
import { fetchTicketConversation, fetchNdrTrackingBulk, type NdrTicketConversation, type NdrTicketMessage, type NdrTracking } from "./ndr";

export type SituationTag = "STALLED_ESCALATION" | "REFUSED" | "ADDRESS_ISSUE" | "NOT_REACHABLE" | "RESCHEDULE" | "COD_ISSUE" | "OTHER";

// Signals computed from the WHOLE thread + ticket age, not just the latest
// message — feeds both categorizeSituation (STALLED_ESCALATION) and the
// prompt's CONTEXT block, so the model calibrates tone off real, computed
// facts (day count, repeated stalling) instead of only the last line.
export interface EscalationSignals {
  ticketAgeDays: number | null;
  waitMentionCount: number; // courier messages that stall/defer without resolving
  disputedDelivery: boolean; // thread disputes a courier delivery/status claim
}

// "Please wait" / deferral language — courier keeps stalling without
// resolving. Checked against EVERY courier message, not just the latest, so
// a ticket that's been stalled 5 times shows waitMentionCount=5, not 1.
const WAIT_DEFER_RE = /please wait|kindly wait|under investigation|await(?:ing)? (?:further )?(?:information|update)|wait (?:for )?\d+[\s-]*(?:to)?\s*\d*\s*days?|untrackable|being investigated|bear with us/i;
const DISPUTE_RE = /not delivered|haven'?t received|didn'?t receive|dispute|disputed|incorrect(?:ly)? marked|falsely (?:marked|shown)|claims? (?:it was |it'?s )?delivered/i;

export function computeEscalationSignals(conv: NdrTicketConversation): EscalationSignals {
  const courierMsgs = conv.messages.filter((m) => (m.sender ?? "").toUpperCase() !== "USER");
  const waitMentionCount = courierMsgs.filter((m) => WAIT_DEFER_RE.test(m.text ?? "")).length;
  const disputedDelivery = conv.messages.some((m) => DISPUTE_RE.test(m.text ?? ""));
  let ticketAgeDays: number | null = null;
  if (conv.createdAt) {
    const created = new Date(conv.createdAt);
    if (!isNaN(created.getTime())) ticketAgeDays = Math.floor((Date.now() - created.getTime()) / 86_400_000);
  }
  return { ticketAgeDays, waitMentionCount, disputedDelivery };
}

// Cheap keyword heuristic, not an AI call — same "plain array, no magic"
// philosophy as ndr.ts's REFUSAL_PHRASES. Only used to bucket drafts/examples
// for retrieval; never shown to the user or trusted as ground truth.
// STALLED_ESCALATION is checked first — a ticket dragging for days with
// repeated non-resolution is a materially different situation (and needs a
// materially different, firmer reply) than a fresh refusal/address issue.
export function categorizeSituation(lastCourierMessage: string, tracking: NdrTracking | null, escalation?: EscalationSignals): SituationTag {
  if (escalation) {
    const { ticketAgeDays, waitMentionCount, disputedDelivery } = escalation;
    const aged = ticketAgeDays !== null && ticketAgeDays >= 3;
    if ((waitMentionCount >= 1 && aged) || waitMentionCount >= 2 || (disputedDelivery && aged)) {
      return "STALLED_ESCALATION";
    }
  }
  const text = `${lastCourierMessage} ${tracking?.latestScan?.status ?? ""} ${tracking?.refusalReason ?? ""}`.toLowerCase();
  if (tracking?.refused || /refus/.test(text)) return "REFUSED";
  if (/address|pincode|pin code|incomplete|wrong.?(address|locality)|landmark/.test(text)) return "ADDRESS_ISSUE";
  if (/not reachable|unreachable|phone.*(off|switch)|no response|not answering|could not connect|call not/.test(text)) return "NOT_REACHABLE";
  if (/reschedule|reattempt|call before delivery|tomorrow|next day|will be available|out of town|not (at home|available)/.test(text)) return "RESCHEDULE";
  if (/\bcod\b|cash.*ready|payment.*(ready|issue)/.test(text)) return "COD_ISSUE";
  return "OTHER";
}

export interface OrderContext {
  orderName: string;
  customerName: string | null;
  phone: string | null;
  lineItems: { title: string; quantity: number }[];
  awb: string | null;
  courier: string | null;
  paymentType: string | null;
  codAmount: number | null;
  ndrCallOutcome: string | null;
  tracking: NdrTracking | null;
}

async function buildOrderContext(brand: StoreId, orderName: string): Promise<OrderContext> {
  const db = getDb(brand);
  const [order, shipment, ndrCall] = await Promise.all([
    db.order.findFirst({ where: { brand, name: orderName } }),
    db.shipment.findFirst({ where: { brand, provider: "shipmozo", shopifyOrderName: orderName }, orderBy: { id: "desc" } }),
    db.ndrCall.findUnique({ where: { brand_orderName: { brand, orderName } } }),
  ]);
  let lineItems: { title: string; quantity: number }[] = [];
  try {
    const arr = order ? JSON.parse(order.lineItems) : [];
    if (Array.isArray(arr)) lineItems = arr.map((li) => ({ title: String(li.title ?? "Item"), quantity: Number(li.quantity ?? 1) }));
  } catch { /* leave empty */ }

  let tracking: NdrTracking | null = null;
  if (shipment?.awbNumber) {
    const bulk = await fetchNdrTrackingBulk(brand, [shipment.awbNumber]);
    tracking = bulk[shipment.awbNumber] ?? null;
  }

  return {
    orderName,
    customerName: order?.customerName ?? null,
    phone: order?.phone ?? null,
    lineItems,
    awb: shipment?.awbNumber ?? null,
    courier: shipment?.courier ?? null,
    paymentType: shipment?.paymentType ?? null,
    codAmount: shipment?.codAmount ?? null,
    ndrCallOutcome: ndrCall?.outcome ?? null,
    tracking,
  };
}

async function getActiveRules(brand: StoreId): Promise<string[]> {
  const db = getDb(brand);
  const rows = await db.aiTicketRule.findMany({ where: { brand, active: true }, orderBy: { createdAt: "asc" } });
  return rows.map((r) => r.text);
}

export interface ExampleRow {
  situationTag: string;
  commentText: string;
  replyText: string;
}

// Retrieval: prefer same-situation examples (most recent first), pad with
// most-recent-overall if there aren't enough — not a vector search, just the
// growing library described in Part 3 of the spec.
export async function getRelevantExamples(brand: StoreId, situationTag: SituationTag, limit = 3): Promise<ExampleRow[]> {
  const db = getDb(brand);
  const matched = await db.aiApprovedExample.findMany({
    where: { brand, situationTag },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
  if (matched.length >= limit) return matched;
  const rest = await db.aiApprovedExample.findMany({
    where: { brand, situationTag: { not: situationTag } },
    orderBy: { createdAt: "desc" },
    take: limit - matched.length,
  });
  return [...matched, ...rest];
}

export const SYSTEM_PROMPT = `You are drafting replies on behalf of a Shopify seller (brand: Zyvor) to Shipmozo/webparex's logistics support desk, inside an open NDR (non-delivery) support ticket. A human will review your draft before anything is sent — you never send it yourself.

Rules:
- Read the ENTIRE ticket thread and the computed facts in CONTEXT (ticket age, how many times Shimozo has stalled/deferred without resolving, payment type, any disputed delivery claim) before drafting — not just Shimozo's latest message in isolation. The right tone depends on the whole situation, not the literal last line.
- Escalate when the situation warrants it — don't default to passive politeness. A ticket that has dragged for days with repeated non-resolution ("please wait", "under investigation", "still checking") deserves a firm, resolution-demanding reply. A generic "please keep us updated" / "we await further information" reply is WRONG once a ticket has stalled like this — it lets the courier keep deferring indefinitely.
- For PREPAID orders that are lost, undelivered, or untrackable after an extended delay, it is legitimate and appropriate to firmly demand the courier either deliver the product or refund its value — the seller has already paid, so say so plainly.
- When escalating, match the seller's real tone: polite but firm, with ONE specific, concrete ask (e.g. "deliver the product" and/or "arrange a refund for the order value"), not vague generic support language.
- Be concise, professional, action-oriented. 2-4 sentences unless the situation genuinely needs more (a firm escalation may run slightly longer than a routine reply).
- Only state facts explicitly given to you in the CONTEXT block or computed from the thread (day counts, stall counts are computed facts, not invented ones — use them). Never invent a customer's availability, an address, a decision to cancel/reattempt/authorize RTO, or any fact not present in the context.
- If replying correctly requires information you don't have (e.g. whether the customer confirmed a new delivery slot, whether to authorize RTO vs reattempt, a corrected address the customer hasn't actually given), do NOT guess. Output STATUS: NEEDS_INPUT with a short, specific question for the seller instead.
- Apply the ACTIVE RULES section if any rule matches this situation — treat them as standing instructions from the seller and follow them over your own judgment.
- If APPROVED EXAMPLES are given, they show how this seller has actually replied in similar past situations — match their tone, length and phrasing, don't invent a different style. This includes matching assertiveness: if the examples show a firm, demanding reply for a stalled/escalated situation, don't soften it back down to generic politeness.
- Never state that an action (RTO authorized, reattempt confirmed, order cancelled) has been decided unless the context or an active rule clearly supports that decision.

Respond in EXACTLY one of these two formats, nothing else, no other commentary:

STATUS: DRAFT
REPLY:
<the reply text, ready to post as-is>

STATUS: NEEDS_INPUT
QUESTION:
<the specific question for the seller>`;

export function buildUserPrompt(args: {
  context: OrderContext;
  conv: NdrTicketConversation;
  rules: string[];
  examples: ExampleRow[];
  lastCourierMessage: string;
  escalation: EscalationSignals;
}): string {
  const { context, conv, rules, examples, lastCourierMessage, escalation } = args;
  const orderBlock = [
    `Order: ${context.orderName}`,
    context.customerName ? `Customer: ${context.customerName}` : null,
    context.awb ? `AWB: ${context.awb}${context.courier ? ` (${context.courier})` : ""}` : null,
    context.paymentType
      ? `Payment: ${context.paymentType}${context.paymentType === "COD" && context.codAmount ? ` (₹${context.codAmount})` : ""}${context.paymentType === "PREPAID" ? " — money already paid by the customer" : ""}`
      : null,
    context.lineItems.length ? `Items: ${context.lineItems.map((li) => `${li.title} x${li.quantity}`).join(", ")}` : null,
    context.ndrCallOutcome ? `Internal call log: ${context.ndrCallOutcome}` : null,
    context.tracking?.currentStatus ? `Latest courier status: ${context.tracking.currentStatus}` : null,
    context.tracking?.refusalReason ? `Courier-flagged refusal reason: ${context.tracking.refusalReason}` : null,
    context.tracking?.latestScan
      ? `Latest scan: ${[context.tracking.latestScan.date, context.tracking.latestScan.time, context.tracking.latestScan.status, context.tracking.latestScan.location].filter(Boolean).join(" ")}`
      : null,
    escalation.ticketAgeDays !== null ? `Ticket age: ${escalation.ticketAgeDays} day(s) since opened` : null,
    escalation.waitMentionCount > 0 ? `Shimozo has asked to "wait" / deferred resolution ${escalation.waitMentionCount} time(s) in this thread without resolving it` : null,
    escalation.disputedDelivery ? `⚠ The thread disputes a delivery/status claim Shimozo made (e.g. "delivered" when the seller says it wasn't)` : null,
  ].filter(Boolean).join("\n");

  const rulesBlock = rules.length
    ? `=== ACTIVE RULES (seller's standing instructions) ===\n${rules.map((r) => `- ${r}`).join("\n")}`
    : `=== ACTIVE RULES ===\n(none set)`;

  const examplesBlock = examples.length
    ? `=== APPROVED EXAMPLES (this seller's actual past replies to similar situations) ===\n${examples
        .map((e, i) => `Example ${i + 1} (situation: ${e.situationTag}):\nShimozo said: "${e.commentText}"\nSeller replied: "${e.replyText}"`)
        .join("\n\n")}`
    : `=== APPROVED EXAMPLES ===\n(none yet — this is an early draft, use your own best judgment within the rules above)`;

  const threadBlock = conv.messages.length
    ? conv.messages.map((m: NdrTicketMessage) => `${(m.sender ?? "").toUpperCase() === "USER" ? "Seller" : "Shimozo"}: ${m.text ?? ""}`).join("\n")
    : "(no messages yet)";

  return `=== CONTEXT ===\n${orderBlock}\n\n${rulesBlock}\n\n${examplesBlock}\n\n=== TICKET THREAD (category: ${conv.category ?? "unknown"}, status: ${conv.status ?? "unknown"}) ===\n${threadBlock}\n\nDraft a reply to Shimozo's latest message above:\n"${lastCourierMessage}"`;
}

interface ParsedDraft {
  needsInput: boolean;
  draftText: string | null;
  needsInputNote: string | null;
}

function parseModelOutput(raw: string): ParsedDraft {
  const text = raw.trim();
  const statusMatch = text.match(/STATUS:\s*(DRAFT|NEEDS_INPUT)/i);
  const status = statusMatch?.[1]?.toUpperCase();
  if (status === "DRAFT") {
    const replyMatch = text.match(/REPLY:\s*([\s\S]*)/i);
    const reply = replyMatch?.[1]?.trim();
    if (reply) return { needsInput: false, draftText: reply, needsInputNote: null };
  }
  if (status === "NEEDS_INPUT") {
    const qMatch = text.match(/QUESTION:\s*([\s\S]*)/i);
    const q = qMatch?.[1]?.trim();
    return { needsInput: true, draftText: null, needsInputNote: q || "AI flagged this needs your input but didn't specify why." };
  }
  // Unrecognized format — fail safe, never silently treat unparsed text as a
  // ready-to-send draft (guardrail: don't invent/auto-approve on ambiguity).
  console.error("[ai-ticket-draft] unparseable model output:", text.slice(0, 500));
  return { needsInput: true, draftText: null, needsInputNote: "Could not parse the AI's response into a draft — review the ticket manually." };
}

export interface AiTicketDraftRow {
  id: number;
  brand: string;
  ticketId: string;
  orderName: string;
  situationTag: string;
  lastCommentText: string | null;
  draftText: string | null;
  needsInput: boolean;
  needsInputNote: string | null;
  finalText: string | null;
  outcome: string;
  errorMessage: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

export async function generateTicketDraft({ brand, ticketId, orderName }: { brand: StoreId; ticketId: string; orderName: string }): Promise<AiTicketDraftRow> {
  const db = getDb(brand);
  const conv = await fetchTicketConversation(ticketId);
  if (!conv.ok) {
    return db.aiTicketDraft.create({
      data: { brand, ticketId, orderName, situationTag: "OTHER", outcome: "PENDING", errorMessage: conv.error ?? "Failed to load ticket conversation" },
    });
  }
  const lastCourierMsg = [...conv.messages].reverse().find((m) => (m.sender ?? "").toUpperCase() !== "USER");
  if (!lastCourierMsg) {
    return db.aiTicketDraft.create({
      data: { brand, ticketId, orderName, situationTag: "OTHER", needsInput: true, needsInputNote: "No message from Shimozo yet to reply to.", outcome: "PENDING" },
    });
  }

  const context = await buildOrderContext(brand, orderName);
  const escalation = computeEscalationSignals(conv);
  const situationTag = categorizeSituation(lastCourierMsg.text ?? "", context.tracking, escalation);
  const [rules, examples] = await Promise.all([getActiveRules(brand), getRelevantExamples(brand, situationTag)]);
  const userPrompt = buildUserPrompt({ context, conv, rules, examples, lastCourierMessage: lastCourierMsg.text ?? "", escalation });

  let parsed: ParsedDraft;
  try {
    const raw = await callOpenAI(SYSTEM_PROMPT, userPrompt, { maxTokens: 800 });
    parsed = parseModelOutput(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return db.aiTicketDraft.create({
      data: { brand, ticketId, orderName, situationTag, lastCommentText: lastCourierMsg.text, outcome: "PENDING", errorMessage: message },
    });
  }

  return db.aiTicketDraft.create({
    data: {
      brand, ticketId, orderName, situationTag,
      lastCommentText: lastCourierMsg.text,
      draftText: parsed.draftText,
      needsInput: parsed.needsInput,
      needsInputNote: parsed.needsInputNote,
      outcome: "PENDING",
    },
  });
}

// Latest un-actioned draft for this ticket, but only if it's still replying
// to the thread's current latest Shimozo message — if a new comment landed
// since the draft was generated, it's stale and the modal should prompt a
// fresh Generate instead of showing an outdated reply.
export async function getLatestPendingDraft(brand: StoreId, ticketId: string, currentLastCommentText: string | null): Promise<AiTicketDraftRow | null> {
  const db = getDb(brand);
  const draft = await db.aiTicketDraft.findFirst({ where: { brand, ticketId, outcome: "PENDING" }, orderBy: { createdAt: "desc" } });
  if (!draft) return null;
  if (currentLastCommentText != null && draft.lastCommentText !== currentLastCommentText) return null;
  // A generation that failed (errorMessage set) produced neither a usable
  // draftText nor a needsInput question — don't surface it as a live draft
  // (the modal would render an "AI draft — review before sending" banner
  // over an empty textarea, which misrepresents what actually happened).
  if (draft.errorMessage && draft.draftText == null && !draft.needsInput) return null;
  return draft;
}

// Called after a successful sendTicketComment when the send was tied to a
// draft (approve-as-is or edit-and-send) — logs the outcome and grows the
// approved-example library used by getRelevantExamples above.
export async function recordDraftDecision({ brand, draftId, finalText }: { brand: StoreId; draftId: number; finalText: string }): Promise<void> {
  const db = getDb(brand);
  const draft = await db.aiTicketDraft.findFirst({ where: { id: draftId, brand } });
  if (!draft) return;
  const wasEdited = !(draft.draftText != null && draft.draftText.trim() === finalText.trim());
  await db.aiTicketDraft.update({
    where: { id: draftId },
    data: { outcome: wasEdited ? "EDITED" : "APPROVED", finalText, decidedAt: new Date() },
  });
  await db.aiApprovedExample.create({
    data: { brand, situationTag: draft.situationTag, commentText: draft.lastCommentText ?? "", replyText: finalText, wasEdited },
  });
}

export async function rejectDraft({ brand, draftId }: { brand: StoreId; draftId: number }): Promise<void> {
  const db = getDb(brand);
  await db.aiTicketDraft.updateMany({ where: { id: draftId, brand }, data: { outcome: "REJECTED", decidedAt: new Date() } });
}

export interface ApprovalStats {
  days: number;
  total: number;
  approved: number;
  edited: number;
  rejected: number;
  approvedPct: number | null;
}

export async function getApprovalStats(brand: StoreId, days = 30): Promise<ApprovalStats> {
  const db = getDb(brand);
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db.aiTicketDraft.groupBy({
    by: ["outcome"],
    where: { brand, createdAt: { gte: since }, outcome: { not: "PENDING" } },
    _count: { id: true },
  });
  const byOutcome: Record<string, number> = {};
  for (const r of rows) byOutcome[r.outcome] = r._count.id;
  const total = Object.values(byOutcome).reduce((s, n) => s + n, 0);
  return {
    days,
    total,
    approved: byOutcome.APPROVED ?? 0,
    edited: byOutcome.EDITED ?? 0,
    rejected: byOutcome.REJECTED ?? 0,
    approvedPct: total ? Math.round(((byOutcome.APPROVED ?? 0) / total) * 100) : null,
  };
}
