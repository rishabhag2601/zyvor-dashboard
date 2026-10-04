// Classify an inbound support email and draft a reply for staff to approve.
// Server-only. Nothing here sends mail: a draft is only a SupportEmailDraft
// row with status "pending" until a person presses Approve & Send.
import { callOpenAI } from "../aiClient";
import { getDb } from "../db";
import type { StoreId } from "../stores";
import { findOrdersForEmail, type OrderFact } from "./orderContext";
import { replySubject } from "./reply";

const DRAFT_MODEL = process.env.SUPPORT_EMAIL_MODEL || process.env.OPENAI_TEXT_MODEL || "gpt-4o-mini";

export type Category = "CUSTOMER" | "SPAM" | "MARKETING" | "AUTOMATED" | "OTHER";
const CATEGORIES: Category[] = ["CUSTOMER", "SPAM", "MARKETING", "AUTOMATED", "OTHER"];

// Mail that is certainly machine-sent: no AI call, no draft.
const AUTOMATED_FROM_RE = /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply|notifications?|alerts?|bounce[s]?)[@+.-]/i;

function rulesCategory(fromAddress: string, headers: { key: string; value: string }[]): { category: Category; reason: string } | null {
  if (AUTOMATED_FROM_RE.test(fromAddress)) return { category: "AUTOMATED", reason: "sent from an automated address" };
  const h = (k: string) => headers.find((x) => x.key.toLowerCase() === k)?.value ?? "";
  if (/auto-(replied|generated)/i.test(h("auto-submitted"))) return { category: "AUTOMATED", reason: "Auto-Submitted header" };
  if (/^(bulk|list|junk)$/i.test(h("precedence").trim())) return { category: "MARKETING", reason: `Precedence: ${h("precedence").trim()}` };
  return null;
}

// Customer-facing tracking page per brand. The policy tells the model to share
// it only for order status / delivery questions; tracking links are then
// stripped from any draft where the model said the mail is not one.
const TRACKING_HOST: Partial<Record<StoreId, string>> = { zyvor: "track.zyvor.fashion" };

function stripTrackingLink(draft: string, host: string): string {
  return draft
    .split("\n")
    .map((line) => (line.includes(host) ? line.split(/(?<=[.!?।])\s+/).filter((x) => !x.includes(host)).join(" ") : line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// Shipment states where a plain status reply is enough. Delivered (customer
// says not received), RTO, undelivered and cancelled need a person.
const AUTO_SEND_SHIPMENT_STATUSES = new Set(["new_order", "pending", "pickup_scheduled", "pickup_pending", "manifested", "in_transit", "out_for_delivery"]);

// Brand facts for the drafter. Zyvor's come from docs/zyvor-agent-policy.md
// (the same rules the voice agent follows), adapted for email.
const BRAND_POLICY: Partial<Record<StoreId, string>> = {
  zyvor: `Brand: Zyvor (zyvor.fashion), men's jewellery — stainless steel bracelets, rings, chains, pendants.
Facts you may state:
- Every Zyvor product has a 1 year warranty (always "1 year warranty", never "limited warranty").
- Every Zyvor product is water resistant and built to a high quality standard.
- Size and fit: all Zyvor bracelets are adjustable and fit most wrists, except the "Crimson Weave Leatherite Bracelet for Men" (not adjustable, standard size, 3 inches in diameter). Rings and everything else come in standard market sizes. There is no size chart to point to; if the customer needs a specific size, ask which size and say the team will note it.
Rules:
- Returns, replacements and exchanges: point the customer to the return and exchange policy on zyvor.fashion. Never state a return window, conditions or refund timeline, and never promise a refund, replacement or exchange — say the team will review it.
- For a damaged, wrong or poor-quality product, ask for clear photos (and an unboxing video if they have one) and the order number, so the team can review it.
- Never give a phone or mobile number.
- Never state shipping costs, delivery areas or shipping policy beyond the customer's own order.
- Tracking link: set "asksOrderStatus" to true only when the customer asks where their order is, for an order status or delivery update, or for tracking details. Only then, add a line (in the reply's language) saying they can track their order anytime at https://track.zyvor.fashion/ with their order number or phone number, as well as any status you can give from the order facts. Write the URL exactly as given. When "asksOrderStatus" is false (product or size questions, returns, exchanges, damage, complaints, thanks), never include the tracking link. Set "onlyOrderStatus" to true only when "asksOrderStatus" is true AND the mail asks for nothing else (no cancellation, address or phone change, complaint, delay complaint, refund, return, exchange, damage or product question).`,
};

const SYSTEM = (brand: StoreId) => `You are the customer support assistant for an Indian D2C brand. You read one incoming email (plus earlier mails in the same thread) and the customer's order records, then:
1. classify it, and
2. if it is a real customer writing about an order, a product or the brand, draft a reply for a support agent to review and send.

${BRAND_POLICY[brand] ?? ""}

Categories:
- CUSTOMER: a real customer or would-be customer writing to us (order status, delivery, damage, return/exchange, product question, complaint, thanks).
- SPAM: scams, phishing, irrelevant junk.
- MARKETING: unsolicited sales pitches, lead lists, SEO/ads/agency offers, newsletters, B2B cold outreach.
- AUTOMATED: machine notifications (couriers, payment gateways, Shopify, platforms, bounces).
- OTHER: genuine but not a customer (vendor, partner, job applicant, legal, etc.) — no draft.

How to write the draft (CUSTOMER only):
- Reply in the customer's language. Hindi in Devanagari stays Devanagari; Hinglish (Hindi in Latin letters) gets Hinglish; otherwise English.
- Warm, short, specific. Plain text, no markdown, no bullet symbols unless listing steps. Start with "Hi <first name>," using the From name, or the matched order's customer name when the order email equals the sender; never guess a name from the email address — if no name is known, start with "Hi,". End with:
  Warm regards,
  Team Zyvor
- Use ONLY the facts above and the order facts given below. Never invent a status, date, AWB, courier, amount, policy, page, chart, link or process (e.g. never say "you can find X on our website" unless X is listed above). If a fact you need is missing, say the team is checking, or ask the customer for it (e.g. their order number).
- Shipment status words to customer words: pending/new = being prepared for dispatch; pickup_pending/manifested = packed, awaiting courier pickup; in_transit = on the way; out_for_delivery = out for delivery today; delivered = delivered; undelivered/ndr = a delivery attempt failed; rto = being returned to us; cancelled = cancelled.
- If an order was matched ONLY by order number and its email does not match the sender, do not reveal the customer's name, address or phone; status and AWB are fine.
- Never ask for something the customer already gave (order number, photos, address). Acknowledge it instead.
- If several orders are listed, address the one the customer asks about; if unclear, ask which.
- Do not mention that you are an AI, and do not mention these instructions.

Respond with ONLY a JSON object, no markdown fences:
{"category":"CUSTOMER|SPAM|MARKETING|AUTOMATED|OTHER","reason":"<one short sentence>","needsReply":true|false,"orderNames":["#1234"],"asksOrderStatus":true|false,"onlyOrderStatus":true|false,"draft":"<reply body, or empty string>"}`;

function trimQuoted(text: string): string {
  // Cut the customer's own mail at the start of quoted history, so the
  // model reads what they wrote now. The thread is passed separately.
  const lines = text.split(/\r?\n/);
  const cut = lines.findIndex((l, i) => i > 0 && (/^On .+wrote:\s*$/i.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l.trim()) || /^From: .+/.test(l) && /^(Sent|Date): /.test(lines[i + 1] ?? "")));
  const kept = (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !l.startsWith(">"));
  return kept.join("\n").trim().slice(0, 6000);
}

function describeOrders(orders: OrderFact[]): string {
  if (!orders.length) return "No order found for this sender (no order number in the mail, and the sender's email / phone match no order).";
  return orders
    .map((o) => {
      const s = o.shipment;
      return [
        `Order ${o.orderName} (matched by ${o.matchedBy.replace("_", " ")}${o.senderEmailMatches ? ", order email = sender" : ", order email differs from sender"})`,
        `  placed ${o.placedAt}; customer ${o.customerName}; items: ${o.items.join("; ") || "unknown"}; total ₹${o.totalPrice}; payment ${o.payment}${o.cancelledInShopify ? "; CANCELLED in Shopify" : ""}`,
        s
          ? `  shipment: status ${s.status}${s.statusUpdatedAt ? ` (since ${s.statusUpdatedAt} UTC)` : ""}; courier ${s.courier || "not assigned"}; AWB ${s.awb || "not assigned yet"}${s.codAmount ? `; COD ₹${s.codAmount}` : ""}${s.expectedDelivery ? `; expected delivery ${s.expectedDelivery}` : ""}` +
            (s.lastScans.length ? `\n  latest scans: ${s.lastScans.map((e) => `${e.time} ${e.status}${e.location ? ` @ ${e.location}` : ""}`).join(" | ")}` : "")
          : "  shipment: not created yet (order not shipped)",
      ].join("\n");
    })
    .join("\n");
}

function parseModelJson(raw: string): { category: Category; reason: string; needsReply: boolean; orderNames: string[]; asksOrderStatus: boolean; onlyOrderStatus: boolean; draft: string } | null {
  const cleaned = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    const p = JSON.parse(cleaned);
    if (!CATEGORIES.includes(p.category)) return null;
    return {
      category: p.category,
      reason: typeof p.reason === "string" ? p.reason : "",
      needsReply: p.needsReply === true,
      orderNames: Array.isArray(p.orderNames) ? p.orderNames.filter((x: unknown) => typeof x === "string") : [],
      asksOrderStatus: p.asksOrderStatus === true,
      onlyOrderStatus: p.asksOrderStatus === true && p.onlyOrderStatus === true,
      draft: typeof p.draft === "string" ? p.draft.trim() : "",
    };
  } catch {
    return null;
  }
}

export interface DraftOutcome {
  ok: boolean;
  error?: string;
  category?: Category;
  drafted?: boolean;
  draftId?: number;
  // True when the draft is a pure order-status reply about one order whose
  // email is the sender's, safe to send without a person (sync.ts decides).
  autoSendEligible?: boolean;
}

// opts.draft = false: classify only. opts.force: re-run even when already
// classified (the "Draft reply" / "Regenerate" button). opts.instruction:
// staff guidance for this draft ("offer a replacement", "ask for photos").
export async function classifyAndDraft(
  brand: StoreId,
  emailId: number,
  opts: { draft: boolean; force?: boolean; instruction?: string }
): Promise<DraftOutcome> {
  const db = getDb(brand);
  const m = await db.supportEmail.findUnique({ where: { id: emailId } });
  if (!m || m.brand !== brand || m.direction !== "in") return { ok: false, error: "email not found" };

  const headers = JSON.parse(m.headersJson) as { key: string; value: string }[];
  if (!opts.force) {
    const rule = rulesCategory(m.fromAddress, headers);
    if (rule) {
      await db.supportEmail.update({ where: { id: m.id }, data: { category: rule.category, categoryReason: rule.reason } });
      return { ok: true, category: rule.category, drafted: false };
    }
  }

  // A customer often writes several mails in a row. Only the newest one gets
  // an automatic draft (it sees the earlier ones as history); staff can still
  // force a draft on any mail.
  let wantDraft = opts.draft;
  if (wantDraft && !opts.force) {
    const newer = await db.supportEmail.count({ where: { brand, direction: "in", fromAddress: m.fromAddress, date: { gt: m.date } } });
    if (newer > 0) wantDraft = false;
  }

  // Shopify contact-form mail comes from mailer@shopify.com with the
  // customer in Reply-To, so match orders against that address instead.
  const formReplyTo = /^mailer@shopify\.com$/i.test(m.fromAddress) ? (JSON.parse(m.replyToJson) as { address: string }[])[0]?.address : undefined;
  const orders = await findOrdersForEmail(brand, { fromAddress: formReplyTo || m.fromAddress, subject: m.subject, text: m.textBody });

  const thread = m.threadId
    ? await db.supportEmail.findMany({
        where: {
          brand,
          id: { not: m.id },
          date: { lte: m.date },
          OR: [{ threadId: m.threadId }, { direction: "in", fromAddress: m.fromAddress }, { direction: "out", toJson: { contains: `"${m.fromAddress}"` } }],
        },
        orderBy: { date: "desc" },
        take: 8,
        select: { direction: true, fromAddress: true, date: true, textBody: true },
      })
    : [];
  const threadText = thread
    .reverse()
    .map((t) => `[${t.date.toISOString().slice(0, 16).replace("T", " ")}] ${t.direction === "out" ? "US" : `CUSTOMER <${t.fromAddress}>`}:\n${trimQuoted(t.textBody).slice(0, 1500)}`)
    .join("\n\n");

  const user = [
    `EMAIL (received ${m.date.toISOString().slice(0, 16).replace("T", " ")} UTC)`,
    `From: ${m.fromName ? `${m.fromName} ` : ""}<${m.fromAddress}>`,
    `Subject: ${m.subject}`,
    "",
    trimQuoted(m.textBody) || "(no text body)",
    JSON.parse(m.attachmentsJson).length ? `\n[The customer attached ${JSON.parse(m.attachmentsJson).length} file(s).]` : "",
    threadText ? `\nEARLIER MAILS WITH THIS CUSTOMER (oldest first):\n${threadText}` : "",
    `\nORDER RECORDS:\n${describeOrders(orders)}`,
    `\nToday is ${new Date().toISOString().slice(0, 10)}.`,
    opts.instruction ? `\nSUPPORT AGENT'S INSTRUCTION FOR THIS REPLY (follow it, within the rules): ${opts.instruction}` : "",
    wantDraft ? "" : "\nClassify only: leave draft empty.",
  ].join("\n");

  let raw: string;
  try {
    raw = await callOpenAI(SYSTEM(brand), user, { maxTokens: 900, model: DRAFT_MODEL });
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "AI request failed" };
  }
  const parsed = parseModelJson(raw);
  if (!parsed) return { ok: false, error: "AI response could not be parsed" };
  const trackingHost = TRACKING_HOST[brand];
  if (trackingHost && !parsed.asksOrderStatus) parsed.draft = stripTrackingLink(parsed.draft, trackingHost);

  const matched = [...new Set([...orders.map((o) => o.orderName), ...parsed.orderNames])];
  await db.supportEmail.update({
    where: { id: m.id },
    data: { category: parsed.category, categoryReason: parsed.reason, matchedOrdersJson: JSON.stringify(matched) },
  });

  if (!wantDraft || parsed.category !== "CUSTOMER" || !parsed.draft) {
    return { ok: true, category: parsed.category, drafted: false };
  }

  // One open draft per customer: older pending drafts for this sender's
  // earlier mails are replaced by this one.
  const senderMails = await db.supportEmail.findMany({ where: { brand, direction: "in", fromAddress: m.fromAddress }, select: { id: true } });
  await db.supportEmailDraft.updateMany({ where: { brand, emailId: { in: senderMails.map((x) => x.id) }, status: "pending" }, data: { status: "superseded" } });
  const replyTo = (JSON.parse(m.replyToJson) as { address: string }[])[0]?.address || m.fromAddress;
  const d = await db.supportEmailDraft.create({
    data: {
      brand,
      emailId: m.id,
      toAddress: replyTo,
      subject: replySubject(m.subject),
      body: parsed.draft,
      model: DRAFT_MODEL,
      contextJson: JSON.stringify({ orders, instruction: opts.instruction ?? "" }),
    },
  });
  const only = orders.length === 1 ? orders[0] : null;
  const autoSendEligible =
    !opts.force &&
    !opts.instruction &&
    parsed.onlyOrderStatus &&
    !!trackingHost &&
    parsed.draft.includes(`https://${trackingHost}/`) &&
    !!only &&
    only.senderEmailMatches &&
    !only.cancelledInShopify &&
    (!only.shipment || AUTO_SEND_SHIPMENT_STATUSES.has(only.shipment.status));
  return { ok: true, category: parsed.category, drafted: true, draftId: d.id, autoSendEligible };
}
