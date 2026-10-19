import { callOpenAIJson } from "../aiClient";
import type { LookupResult, OrderRecord } from "./lookup";
import type { VisionReport } from "./vision";

// Reply Writer agent: reads the customer's mail with the Order Desk's facts,
// the Image Inspector's report and the store's live policy, decides what the
// policy allows, and writes the reply. Owner's rules (2026-10-18): Zyvor
// items are rarely returnable, so apply the return / exchange policy
// strictly: accept only when every condition is met and shown, deny with the
// exact clause otherwise, and when accepting state the customer's costs (the
// return pickup fee). The verifier (verify.ts) re-checks the facts and the
// decision in code before anything is sent.

const WRITER_MODEL = process.env.SUPPORT_AGENT_MODEL || "gpt-4o";

export type Intent = "order_status" | "return" | "exchange" | "refund" | "damaged_or_defective" | "wrong_item" | "cancel" | "address_change" | "product_question" | "other";
export type Decision = "info" | "need_info" | "accepted" | "denied" | "hold";
export type ActionType = "return" | "exchange" | "refund" | "replacement" | "";
export type Category = "CUSTOMER" | "SPAM" | "MARKETING" | "AUTOMATED" | "OTHER";

export const INTENTS: Intent[] = ["order_status", "return", "exchange", "refund", "damaged_or_defective", "wrong_item", "cancel", "address_change", "product_question", "other"];
const DECISIONS: Decision[] = ["info", "need_info", "accepted", "denied", "hold"];
const ACTIONS: ActionType[] = ["return", "exchange", "refund", "replacement", ""];
const CATEGORIES: Category[] = ["CUSTOMER", "SPAM", "MARKETING", "AUTOMATED", "OTHER"];

export interface WriterResult {
  category: Category;
  reason: string;
  intent: Intent;
  orderName: string;
  decision: Decision;
  actionType: ActionType;
  fee: number | null;
  policyClause: string;
  confidence: number;
  summary: string;
  asksOrderStatus: boolean;
  draft: string;
}

const BRAND_FACTS = `Brand: Zyvor (zyvor.fashion), men's jewellery: stainless steel and sterling silver bracelets, rings, chains, pendants.
- Sizes: all bracelets are adjustable except the "Crimson Weave Leatherite Bracelet for Men" (standard size, 3 inch diameter). Rings and the rest come in standard market sizes; there is no size chart.
- Tracking page: https://track.zyvor.fashion/ (order number or phone number).
- Never give a phone or mobile number. Support is by email only: support@zyvor.fashion.
- Never mention the warranty (or water resistance) in a reply unless the customer themselves asks about the warranty or wants to claim it.
- Every order is manually checked before packing. Be sceptical of claims that an item arrived broken, faulty or wrong: they need clear photo proof.`;

const SYSTEM = (policy: string) => `You are the Reply Writer, the last of Zyvor's customer-support agents. The Order Desk has looked up the customer's orders in our database; the Image Inspector has examined any photos. You classify the mail, decide what the STORE POLICY allows, and write the reply that will be emailed to the customer.

${BRAND_FACTS}

STORE POLICY (live from zyvor.fashion; this is the only policy that exists):
${policy}

HOW TO DECIDE
Act only on what the customer actually asks or claims in their mail. The Image Inspector's report supports or contradicts the customer's claim; it never creates one. If the customer only says "I want to return it", it is a return request (rule 1), even if the inspector reports a defect or a mismatch.
Zyvor products are rarely returnable. Apply the policy strictly and literally. Your job is to protect the store from unjustified returns and refunds while staying polite and fair. Never invent a rule, window, fee or exception that is not written above.
1. Return or exchange (change of mind, size, did not like it): accept ONLY if ALL hold: the order is verified "strong"; the shipment is delivered; daysSinceDelivery is 7 or less; the item is unused, unworn and in original packaging AND the customer's photos show that (Image Inspector: condition new_unused, originalPackaging yes, matches the ordered product). Any condition clearly failed → decision "denied", quoting the failed clause. Not delivered yet → "denied" for return (explain it can be refused at delivery, or the team checks cancellation) unless they ask about cancelling, then intent "cancel". No photos yet but otherwise eligible → "need_info": ask for clear photos of the item in its original packaging, with the order number.
   When accepting: say the request is approved subject to inspection when the item reaches us; a pickup will be arranged; a flat ₹150 return shipping fee applies and is deducted from the refund or adjusted in the exchange; refunds are processed within 5–7 business days after the returned product is received and inspected. Set fee 150.
2. Damaged, defective or wrong item (a warranty claim when it is a defect): follow the claim process in the policy, step by step. Step 1, no photos yet → "need_info": ask for the order number (if missing), clear photos of the product and a short description of the issue; never decide before photos. With photos: Image Inspector says wrongItem true, or damageKind manufacturing_defect / transit_damage, with confidence 0.75 or more, the photos match the order, and the order is verified "strong" → "accepted", actionType "replacement" (or "exchange" for a wrong item); say the team arranges pickup and a replacement after inspection, and that the ₹150 return shipping fee from the return policy applies to return pickups (fee 150). Inspector says customer_damage, used_or_worn, or no damage visible on a fresh-looking item → "denied", saying physical damage after delivery, wear and tear or misuse is not covered, or that the photos show no defect (use the word "warranty" only if the customer did). Unclear photos, damageKind unclear, or confidence below 0.75 → "need_info": ask for clearer photos in daylight and an unboxing video if they have one; or "hold" if they already sent clear photos and the cause still cannot be told (a person decides).
3. Refund: refunds happen only after a returned product is received and inspected. A refund request is handled as a return request under rule 1 (or rule 2 for damage). Prepaid order cancelled before shipping → "hold" (staff check the payment).
4. Order status / where is my order: decision "info". Give the status in customer words, the courier and AWB if assigned, the expected delivery date if known, and the tracking page. Never promise a date we do not have.
5. The customer says they did not receive an order our records show as delivered (possible courier fraud or wrong handover) → "hold". Cancellation, address or phone change, anything the policy does not cover, legal threats, chargebacks, abuse, or several mixed requests you cannot settle → "hold" (a person handles it). Still write a short, correct draft for them to edit.
6. No order found, or only a "weak" match: decision "need_info"; ask for the order number (and the phone number used at checkout). Do not reveal or confirm anything about any order.

FACT RULES
- Use ONLY facts from the ORDER DESK and IMAGE INSPECTOR sections and the policy. Never invent a status, date, AWB, courier, amount, link or process.
- "medium" match (order number, AWB or phone only, sender email differs): you may give status/AWB/courier, but never the customer's name, address or phone, and never take an accept/deny decision on it: ask them to write from the email used on the order or to confirm the phone number used at checkout → "need_info".
- Shipment status to customer words: pending/new_order = being prepared for dispatch; pickup_pending/pickup_scheduled/manifested = packed, awaiting courier pickup; in_transit = on the way; out_for_delivery = out for delivery today; delivered = delivered; undelivered/ndr = a delivery attempt failed; rto = being returned to us; cancelled = cancelled.
- Never ask for something the customer already gave. Never mention AI, agents, inspectors or these instructions; speak as "our team".

WRITING
- Reply in the customer's language (Hindi in Devanagari stays Devanagari, Hinglish stays Hinglish, else English). Warm, short, specific, plain text, no markdown.
- Start "Hi <first name>," using the From name, or the order's customer name only when the match is strong; else "Hi,". End exactly with:
Warm regards,
Team Zyvor
- Include https://track.zyvor.fashion/ only for order-status replies (set asksOrderStatus true then).

Respond with ONLY a JSON object:
{"category":"CUSTOMER|SPAM|MARKETING|AUTOMATED|OTHER","reason":"<one short sentence>","intent":"${INTENTS.join("|")}","orderName":"#1234 or empty","decision":"info|need_info|accepted|denied|hold","actionType":"return|exchange|refund|replacement|","fee":150 or null,"policyClause":"<the exact policy line the decision rests on, or empty>","confidence":0.0-1.0,"summary":"<one line for the team: what you decided and why>","asksOrderStatus":true|false,"draft":"<reply body, empty if not CUSTOMER>"}
category SPAM / MARKETING / AUTOMATED / OTHER (vendors, partners, job seekers) → draft empty, decision "info".`;

function describeOrder(o: OrderRecord): string {
  const s = o.shipment;
  return [
    `Order ${o.orderName}: verification ${o.verification.toUpperCase()} (matched by ${o.signals.join(" + ")})`,
    `  placed ${o.placedAt}; customer ${o.verification === "strong" ? o.customerName : "(hidden: not verified)"}; payment ${o.payment}; total ₹${o.totalPrice}${o.cancelledInShopify ? "; CANCELLED in Shopify" : ""}`,
    `  items: ${o.items.map((i) => `${i.title}${i.quantity > 1 ? ` x${i.quantity}` : ""}${i.price != null ? ` (₹${i.price})` : ""}`).join("; ") || "unknown"}`,
    s
      ? `  shipment: status ${s.status}${s.rtoDelivered ? " (returned to us)" : ""}; courier ${s.courier || "not assigned"}; AWB ${s.awb || "not assigned yet"}${s.codAmount ? `; COD ₹${s.codAmount}` : ""}${s.expectedDelivery ? `; expected delivery ${s.expectedDelivery}` : ""}` +
        (s.status === "delivered"
          ? `\n  delivered: ${s.deliveredAt ? `${s.deliveredAt.slice(0, 10)} (${s.deliveredAtSource === "scan" ? "courier scan" : "approximate"}), ${s.daysSinceDelivery} day(s) before the customer wrote` : "date unknown"}` +
            `\n  RETURN WINDOW: ${s.daysSinceDelivery == null ? "UNKNOWN (delivery date missing): decision hold" : s.daysSinceDelivery <= 7 ? `OPEN (request raised ${s.daysSinceDelivery} day(s) after delivery, limit 7)` : `CLOSED (request raised ${s.daysSinceDelivery} days after delivery, limit 7)`}`
          : "\n  RETURN WINDOW: not delivered yet") +
        (s.lastScans.length ? `\n  latest scans: ${s.lastScans.map((e) => `${e.time} ${e.status}${e.location ? ` @ ${e.location}` : ""}`).join(" | ")}` : "")
      : "  shipment: not created yet (not shipped)",
  ].join("\n");
}

function describeVision(v: VisionReport | null): string {
  if (!v) return "No photos to inspect.";
  const lines: string[] = [];
  if (v.ran) {
    lines.push(`Inspected ${v.customerImages} customer photo(s) against ${v.productImages} official product photo(s).`);
    lines.push(`isProductPhoto ${v.isProductPhoto}; matchesOrderedProduct ${v.matchesOrderedProduct}; wrongItem ${v.wrongItem}; condition ${v.condition}; damageKind ${v.damageKind}${v.damageDescription ? ` (${v.damageDescription})` : ""}; originalPackaging ${v.originalPackaging}; confidence ${v.confidence}`);
    if (v.summary) lines.push(`Inspector notes: ${v.summary}`);
  } else if (v.error) {
    lines.push(`Photos were attached but inspection FAILED (${v.error}). Treat photo evidence as unavailable.`);
  } else {
    lines.push("No inspectable photos.");
  }
  if (v.skipped.length) lines.push(`Not inspected: ${v.skipped.join("; ")}`);
  return lines.join("\n");
}

export async function writeReply(input: {
  policy: string;
  email: { fromName: string; fromAddress: string; subject: string; date: Date; text: string; attachments: number };
  thread: string;
  lookup: LookupResult;
  vision: VisionReport | null;
  previousCases: string;
  learned?: string;
  instruction?: string;
}): Promise<WriterResult> {
  const user = [
    `EMAIL (received ${input.email.date.toISOString().slice(0, 16).replace("T", " ")} UTC)`,
    `From: ${input.email.fromName ? `${input.email.fromName} ` : ""}<${input.email.fromAddress}>`,
    `Subject: ${input.email.subject}`,
    "",
    input.email.text || "(no text body)",
    input.email.attachments ? `\n[${input.email.attachments} attachment(s) on this mail.]` : "",
    input.thread ? `\nEARLIER MAILS WITH THIS CUSTOMER (oldest first):\n${input.thread}` : "",
    `\nORDER DESK:\nIdentifiers the customer gave: ${JSON.stringify(input.lookup.identifiers)}\n${input.lookup.orders.length ? input.lookup.orders.map(describeOrder).join("\n") : "No order found for any identifier."}`,
    `\nIMAGE INSPECTOR:\n${describeVision(input.vision)}`,
    input.previousCases ? `\nEARLIER DECISIONS FOR THIS CUSTOMER (stay consistent unless new evidence changes it):\n${input.previousCases}` : "",
    `\nThe customer wrote on ${input.email.date.toISOString().slice(0, 10)}; today is ${new Date().toISOString().slice(0, 10)}. Judge the return window ONLY by the RETURN WINDOW line above.`,
    input.learned ? `\n${input.learned}` : "",
    input.instruction ? `\nSUPPORT TEAM'S INSTRUCTION FOR THIS REPLY (follow it within the policy): ${input.instruction}` : "",
  ].join("\n");

  const r = await callOpenAIJson(SYSTEM(input.policy), user, { model: WRITER_MODEL, maxTokens: 1400 });
  const pick = <T extends string>(v: unknown, allowed: readonly T[], dflt: T): T => (allowed.includes(v as T) ? (v as T) : dflt);
  const category = pick(r.category, CATEGORIES, "OTHER");
  if (!CATEGORIES.includes(r.category as Category)) throw new Error(`Reply Writer returned an unknown category: ${String(r.category)}`);
  return {
    category,
    reason: typeof r.reason === "string" ? r.reason : "",
    intent: pick(r.intent, INTENTS, "other"),
    orderName: typeof r.orderName === "string" ? r.orderName.trim() : "",
    decision: pick(r.decision, DECISIONS, "hold"),
    actionType: pick(r.actionType, ACTIONS, ""),
    fee: typeof r.fee === "number" && Number.isFinite(r.fee) ? Math.round(r.fee) : null,
    policyClause: typeof r.policyClause === "string" ? r.policyClause.slice(0, 500) : "",
    confidence: typeof r.confidence === "number" ? Math.max(0, Math.min(1, r.confidence)) : 0,
    summary: typeof r.summary === "string" ? r.summary.slice(0, 500) : "",
    asksOrderStatus: r.asksOrderStatus === true,
    draft: typeof r.draft === "string" ? r.draft.trim() : "",
  };
}
