// NDR AI auto-reply — classifies each open-NDR ticket's live courier reason
// text into CUSTOMER_CANCELLED (flag for review, never auto-reply) or a
// re-attempt category (auto-reply with that category's template), per the
// explicit safety principle: match on pattern/meaning via an AI classifier
// (courier phrasing varies too much for exact-string matching), and when
// uncertain whether it's a cancellation, default to CUSTOMER_CANCELLED
// (flag) rather than risk auto-replying on a real refusal.
//
// Distinct from app/api/shipmozo/ai-ticket-draft.ts (the free-text
// thread-drafting agent with a few-shot learning loop) — this is a much
// narrower deterministic-template system: fixed reply text per category,
// editable via NdrReplyRule, not model-generated prose.
import type { StoreId } from "../../../lib/stores";
import { getDb } from "../../../lib/db";
import { callOpenAI } from "../../../lib/aiClient";
import { listNdrOrders, fetchNdrTrackingBulk, sendTicketComment } from "./ndr";

export const NDR_REPLY_CATEGORIES = [
  "CUSTOMER_CANCELLED",
  "CHARGES_PENDING",
  "WRONG_ADDRESS",
  "UNAVAILABLE",
  "REATTEMPT_INSTRUCTION",
  "OTHER",
] as const;
export type NdrReplyCategory = (typeof NDR_REPLY_CATEGORIES)[number];

const STANDARD_REATTEMPT_REPLY =
  "Place a call to consignee and deliver as soon as possible, we had contacted the customer and confirmed";

// Seed rules — inserted once per brand the first time getActiveReplyRules
// runs and finds none. Matches the task's exact category set + reply texts;
// all fields (description, replyText, active) are editable afterward via the
// rules API without touching this code.
const SEED_RULES: { category: NdrReplyCategory; label: string; description: string; replyText: string | null }[] = [
  {
    category: "CUSTOMER_CANCELLED",
    label: "Customer cancelled / refused delivery",
    description:
      "The CUSTOMER cancelled, refused, or declined the order — e.g. 'Consignee refused to accept', " +
      "'Order cancelled by consignee', 'Code not shared' / 'OTP not shared', 'Customer refused delivery', " +
      "'Consignee denied', or any semantically similar customer-initiated cancellation/refusal. This branch " +
      "takes priority over every other category — if a reason could plausibly be read as a cancellation, " +
      "classify it here rather than as a re-attempt category.",
    replyText: null,
  },
  {
    category: "CHARGES_PENDING",
    label: "Necessary charges pending from consignee",
    description: "Delivery blocked on an unpaid charge/fee/COD amount owed by the consignee at time of delivery.",
    replyText: STANDARD_REATTEMPT_REPLY,
  },
  {
    category: "WRONG_ADDRESS",
    label: "No such consignee at the given address",
    description: "Wrong, incomplete, or unknown address — courier could not locate the consignee at the given address.",
    replyText:
      "Place a call to consignee and ask for location confirmation and deliver as soon as possible, we had contacted the customer and confirmed",
  },
  {
    category: "UNAVAILABLE",
    label: "Consignee unavailable",
    description: "Consignee was not available, not reachable, or not present at the time of delivery attempt.",
    replyText: STANDARD_REATTEMPT_REPLY,
  },
  {
    category: "REATTEMPT_INSTRUCTION",
    label: "Reattempted / as per NDR instruction",
    description: "Courier reattempted or is following a generic NDR-instruction status, with no specific blocker stated.",
    replyText: STANDARD_REATTEMPT_REPLY,
  },
  {
    category: "OTHER",
    label: "Any other non-cancellation reason (default)",
    description: "Any non-cancellation NDR reason that doesn't clearly match one of the categories above.",
    replyText: STANDARD_REATTEMPT_REPLY,
  },
];

export interface NdrReplyRuleRow {
  id: number;
  category: NdrReplyCategory;
  label: string;
  description: string;
  replyText: string | null;
  active: boolean;
}

export async function getActiveReplyRules(store: StoreId): Promise<NdrReplyRuleRow[]> {
  const db = getDb(store);
  let rows = await db.ndrReplyRule.findMany({ where: { brand: store }, orderBy: { id: "asc" } });
  if (rows.length === 0) {
    await db.ndrReplyRule.createMany({
      data: SEED_RULES.map((r) => ({ brand: store, category: r.category, label: r.label, description: r.description, replyText: r.replyText })),
    });
    rows = await db.ndrReplyRule.findMany({ where: { brand: store }, orderBy: { id: "asc" } });
  }
  return rows
    .filter((r) => r.active)
    .map((r) => ({ id: r.id, category: r.category as NdrReplyCategory, label: r.label, description: r.description, replyText: r.replyText, active: r.active }));
}

function normalizeReasonKey(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function buildClassifierSystemPrompt(rules: NdrReplyRuleRow[]): string {
  const list = rules.map((r) => `- ${r.category}: ${r.label} — ${r.description}`).join("\n");
  return (
    "You classify a courier's NDR (non-delivery report) reason text into exactly one category code. " +
    "Courier phrasing varies a lot between couriers — match on meaning, not exact string.\n\n" +
    `Categories:\n${list}\n\n` +
    "SAFETY RULE (highest priority): if the text could plausibly mean the customer cancelled, refused, or " +
    "declined the order — even partially or ambiguously — you MUST answer CUSTOMER_CANCELLED. Never guess a " +
    "re-attempt category when a cancellation reading is plausible. When genuinely uncertain between " +
    "CUSTOMER_CANCELLED and anything else, still answer CUSTOMER_CANCELLED.\n\n" +
    "If the reason doesn't match any category's description, answer OTHER.\n\n" +
    "Respond with ONLY the category code on a single line — nothing else, no punctuation, no explanation."
  );
}

async function classifyViaAi(reasonText: string, rules: NdrReplyRuleRow[]): Promise<NdrReplyCategory> {
  const system = buildClassifierSystemPrompt(rules);
  const raw = await callOpenAI(system, `NDR reason text: "${reasonText}"`, { maxTokens: 20 });
  const answer = raw.trim().toUpperCase().replace(/[^A-Z_]/g, "");
  const validCodes = new Set(rules.map((r) => r.category));
  if (validCodes.has(answer as NdrReplyCategory)) return answer as NdrReplyCategory;
  // Fail-safe: an unparseable/unexpected model response is treated as
  // uncertain — flag for review rather than risk an incorrect auto-reply.
  return "CUSTOMER_CANCELLED";
}

// Cache is intentionally not brand-scoped — courier NDR phrasing is the same
// vocabulary across brands (Shipmozo/webparex serving all three), so reusing
// a classification for identical reason text across brands is safe and cuts
// AI calls further. brand-specific rule edits still apply per-brand at the
// reply-lookup step below, independent of this cache.
export async function classifyReason(store: StoreId, reasonText: string, rules: NdrReplyRuleRow[]): Promise<NdrReplyCategory> {
  const db = getDb(store);
  const key = normalizeReasonKey(reasonText);
  const cached = await db.ndrReasonClassification.findUnique({ where: { reasonKey: key } });
  if (cached) return cached.category as NdrReplyCategory;

  const category = await classifyViaAi(reasonText, rules);
  try {
    await db.ndrReasonClassification.create({ data: { reasonKey: key, reasonText, category } });
  } catch {
    // Unique-constraint race (two orders sharing a brand-new phrase classified
    // concurrently) — harmless, the other writer's row already has it.
  }
  return category;
}

export interface AutoReplyPassResult {
  ok: boolean;
  checked: number;
  autoReplied: number;
  flagged: number;
  skipped: number;
  errors: { orderName: string | null; ticketId: string; error: string }[];
}

// One pass: for every NDR order with an open ticket + a live courier reason,
// classify and act — unless the same (ticketId, reasonText) was already
// actioned (dedup via the log's latest row for that ticket), in which case
// it's skipped so an unchanged reason doesn't get re-flagged/re-replied
// every run.
export async function runAutoReplyPass(store: StoreId): Promise<AutoReplyPassResult> {
  const db = getDb(store);
  const settings = await db.ndrAutoReplySettings.upsert({
    where: { brand: store },
    create: { brand: store },
    update: {},
  });

  const result: AutoReplyPassResult = { ok: true, checked: 0, autoReplied: 0, flagged: 0, skipped: 0, errors: [] };
  if (!settings.autoReplyEnabled) return result;

  const rules = await getActiveReplyRules(store);
  const ruleByCategory = new Map(rules.map((r) => [r.category, r]));
  const otherRule = ruleByCategory.get("OTHER");

  const list = await listNdrOrders({ store });
  if (!list.ok) return { ...result, ok: false, errors: [{ orderName: null, ticketId: "", error: list.error ?? "NDR list fetch failed" }] };

  const ticketed = list.orders.filter((o) => o.ticketId && o.awb);
  if (ticketed.length === 0) return result;

  const tracking = await fetchNdrTrackingBulk(store, ticketed.map((o) => o.awb as string));

  for (const order of ticketed) {
    const ticketId = order.ticketId as string;
    result.checked++;
    const t = tracking[order.awb as string];
    const reasonText = t?.latestScan?.status || t?.currentStatus || null;
    if (!reasonText) {
      result.skipped++;
      continue;
    }

    try {
      const lastLog = await db.ndrAutoReplyLog.findFirst({ where: { brand: store, ticketId }, orderBy: { createdAt: "desc" } });
      if (lastLog && lastLog.reasonText === reasonText) {
        result.skipped++;
        continue;
      }

      const category = await classifyReason(store, reasonText, rules);

      if (category === "CUSTOMER_CANCELLED") {
        await db.ndrAutoReplyLog.create({
          data: { brand: store, orderName: order.order ?? "", awb: order.awb, ticketId, reasonText, category, action: "FLAGGED", replyText: null },
        });
        result.flagged++;
        continue;
      }

      const rule = ruleByCategory.get(category) ?? otherRule;
      const replyText = rule?.replyText ?? STANDARD_REATTEMPT_REPLY;
      const sent = await sendTicketComment({ ticketId, comment: replyText });
      if (!sent.ok) {
        result.errors.push({ orderName: order.order, ticketId, error: sent.message });
        continue;
      }
      await db.ndrAutoReplyLog.create({
        data: { brand: store, orderName: order.order ?? "", awb: order.awb, ticketId, reasonText, category, action: "AUTO_REPLIED", replyText },
      });
      result.autoReplied++;
    } catch (err) {
      result.errors.push({ orderName: order.order, ticketId, error: err instanceof Error ? err.message : String(err) });
    }
  }

  return result;
}

// Latest FLAGGED row per ticketId, for the NDR tab's "needs review" badge —
// a ticket that was later re-classified as a reply category (reason changed)
// no longer shows as flagged, since only the most recent row per ticket
// counts.
export async function getFlaggedTicketIds(store: StoreId): Promise<Set<string>> {
  const db = getDb(store);
  // NDR volume is small (tens of rows) — fetch recent history and reduce to
  // "latest row per ticketId" in JS rather than a window-function query.
  const rows = await db.ndrAutoReplyLog.findMany({
    where: { brand: store },
    orderBy: { createdAt: "desc" },
    take: 500,
    select: { ticketId: true, action: true },
  });
  const latestByTicket = new Map<string, string>();
  for (const r of rows) {
    if (!latestByTicket.has(r.ticketId)) latestByTicket.set(r.ticketId, r.action);
  }
  return new Set([...latestByTicket.entries()].filter(([, action]) => action === "FLAGGED").map(([ticketId]) => ticketId));
}
