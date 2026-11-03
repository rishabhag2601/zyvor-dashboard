import { ORDER_REF_RE, orderNumberOf } from "../orderName";
import type { LookupResult, OrderRecord } from "./lookup";
import type { VisionReport } from "./vision";
import type { WriterResult } from "./writer";

// The verifier: plain code, no AI. Every reply the Reply Writer produces is
// checked against the database facts and the policy conditions before it may
// be sent without a person. Any problem keeps the reply as a draft for staff
// ("held"), with the reasons shown in the inbox. It never edits the reply.

export const MIN_CONFIDENCE = 0.75;
const RETURN_WINDOW_DAYS = 7;
const RETURN_FEE = 150;
const TRACKING_URL = "https://track.zyvor.fashion/";

export interface VerifyResult {
  ok: boolean;
  problems: string[];
}

const STATUS_WORDS: { re: RegExp; ok: (status: string) => boolean; label: string }[] = [
  { re: /\bout for delivery\b/i, ok: (s) => s === "out_for_delivery", label: "out for delivery" },
  { re: /\b(has been|was|got|is) delivered\b/i, ok: (s) => s === "delivered", label: "delivered" },
  { re: /\b(is|has been) (shipped|dispatched)\b|\bon (its|the) way\b|\bin transit\b/i, ok: (s) => ["in_transit", "out_for_delivery", "delivered", "undelivered", "ndr", "manifested", "pickup_pending", "pickup_scheduled"].includes(s), label: "shipped / on the way" },
];

// Words a customer uses when claiming a damaged, broken, faulty or wrong
// item (English, Hinglish, Hindi). Accepting such a claim needs one of these
// in the customer's own mail, so photos alone can never create a claim.
const CLAIM_RE = /damag|broke|broken|defect|faulty|crack|scratch|tarnish|rust|peel|fade|colou?r (gone|chang)|wrong|different|not (the )?same|mismatch|incorrect|missing|torn|bent|kharab|toot|tut[ai]|galat|alag|dusra|टूट|खराब|गलत|अलग|दूसरा/i;

const NOT_RECEIVED_RE = /not (been )?(yet )?(delivered|received)|(didn'?t|did not|haven'?t|have not|never) (get|got|receive)|not (got|get) (my|the)|nahi (mila|aaya|aya)|nhi (mila|aaya|aya)|नहीं मिला|नहीं आया/i;

export function verifyReply(w: WriterResult, lookup: LookupResult, vision: VisionReport | null, customerText = ""): VerifyResult {
  const problems: string[] = [];
  const draft = w.draft;
  const orders = lookup.orders;
  const order: OrderRecord | undefined = orders.find((o) => o.orderName === w.orderName) ?? (orders.length === 1 ? orders[0] : undefined);
  const knownNames = new Set(orders.filter((o) => o.verification !== "weak").map((o) => o.orderName));

  if (w.category !== "CUSTOMER") return { ok: false, problems: [`not a customer mail (${w.category})`] };
  if (!draft) problems.push("empty reply");
  if (w.decision === "hold") problems.push("the Reply Writer handed this to a person");
  if (w.confidence < MIN_CONFIDENCE) problems.push(`low confidence (${w.confidence.toFixed(2)})`);
  if (!/Team Zyvor\s*$/.test(draft)) problems.push("missing the Team Zyvor sign-off");

  // Facts in the reply must come from the matched orders.
  const knownNums = new Set([...knownNames].map(orderNumberOf));
  for (const m of draft.matchAll(ORDER_REF_RE)) if (!knownNums.has(m[1])) problems.push(`mentions order ${m[0].trim()}, which is not a verified match`);
  if (/(?:\+?91[\s-]?)?\b[6-9]\d{9}\b/.test(draft)) problems.push("contains a phone number");
  const awbs = new Set(orders.map((o) => o.shipment?.awb).filter(Boolean));
  for (const m of draft.matchAll(/\b[A-Z0-9]{9,20}\b/g)) if (/\d{6}/.test(m[0]) && !awbs.has(m[0])) problems.push(`mentions ${m[0]}, which is not this order's AWB`);
  const amounts = new Set<number>([RETURN_FEE]);
  for (const o of orders) {
    amounts.add(Math.round(o.totalPrice));
    if (o.shipment?.codAmount) amounts.add(Math.round(o.shipment.codAmount));
    for (const i of o.items) if (i.price != null) amounts.add(Math.round(i.price));
  }
  for (const m of draft.matchAll(/(?:₹|rs\.?|inr)\s?([\d,]+(?:\.\d+)?)/gi)) {
    const n = Math.round(Number(m[1].replace(/,/g, "")));
    if (!amounts.has(n)) problems.push(`mentions ₹${n}, which matches no order amount or policy fee`);
  }
  if (draft.includes("track.zyvor.fashion") && w.intent !== "order_status") problems.push("tracking link in a reply that is not about order status");
  if (/https?:\/\//.test(draft.replace(TRACKING_URL, "").replace(/https?:\/\/(www\.)?zyvor\.fashion\/?[^\s]*/g, ""))) problems.push("contains a link we did not provide");
  if (order?.shipment) for (const w2 of STATUS_WORDS) if (w2.re.test(draft) && !w2.ok(order.shipment.status)) problems.push(`says "${w2.label}" but the shipment status is ${order.shipment.status}`);
  if (/\b(within|in) \d+\s*(business |working )?days?\b/i.test(draft) && w.intent === "order_status" && !order?.shipment?.expectedDelivery) problems.push("promises a delivery time we do not have");

  // Who can be told what.
  if (w.decision === "info" && w.intent === "order_status") {
    if (!order) problems.push("status reply without a single matched order");
    else if (order.verification === "weak") problems.push("status reply on a name-only match");
  }
  if ((w.decision === "accepted" || w.decision === "denied") && order?.verification !== "strong") problems.push("accept/deny decision without a strongly verified order");
  if (w.decision === "need_info" && orders.length === 0 && /(?:#|\bZYV-?)\d{3,6}/i.test(draft)) problems.push("asks for an order number but quotes one");

  // Policy conditions, re-checked from the facts.
  if (w.decision === "accepted") {
    if (!w.actionType) problems.push("accepted without saying what is accepted");
    const s = order?.shipment;
    if (w.actionType === "return" || w.actionType === "exchange" || w.actionType === "refund") {
      if (!s || s.status !== "delivered") problems.push("accepted a return/exchange on an order that is not delivered");
      else if (s.daysSinceDelivery == null) problems.push("delivery date unknown, cannot check the 7-day window");
      else if (s.daysSinceDelivery > RETURN_WINDOW_DAYS) problems.push(`delivered ${s.daysSinceDelivery} days ago, past the ${RETURN_WINDOW_DAYS}-day window`);
      if (w.intent === "return" || w.intent === "exchange" || w.intent === "refund") {
        if (!vision?.ran) problems.push("accepted without inspected photos");
        else if (vision.condition !== "new_unused" || vision.originalPackaging !== "yes" || vision.matchesOrderedProduct !== "yes") problems.push(`photos do not show an unused item in original packaging (${vision.condition}, packaging ${vision.originalPackaging}, match ${vision.matchesOrderedProduct})`);
      }
    }
    if (w.actionType === "replacement" || w.intent === "damaged_or_defective" || w.intent === "wrong_item") {
      if (!CLAIM_RE.test(customerText)) problems.push("accepted a damage/wrong-item claim the customer did not make in writing");
      if (!vision?.ran) problems.push("accepted a damage/wrong-item claim without inspected photos");
      else {
        const genuine = vision.wrongItem || vision.damageKind === "manufacturing_defect" || vision.damageKind === "transit_damage";
        if (!genuine) problems.push(`photos do not show a defect or wrong item (${vision.damageKind})`);
        if ((vision.confidence ?? 0) < MIN_CONFIDENCE) problems.push(`photo inspection not confident enough (${vision.confidence})`);
      }
    }
    if ((w.actionType === "return" || w.actionType === "exchange" || w.actionType === "replacement") && !/150/.test(draft)) problems.push("accepted a pickup without stating the ₹150 return shipping fee");
  }

  // Owner (2026-10-19): the warranty is mentioned only to a customer who asks about it.
  if (/warrant|guarantee|water[- ]?(resistant|proof)/i.test(draft) && !/warrant|guarant|वारंटी|गारंटी/i.test(customerText)) problems.push("mentions the warranty, which the customer did not ask about");

  // "Never got it" against a delivered status is a courier dispute: a person handles it.
  if (order?.shipment?.status === "delivered" && NOT_RECEIVED_RE.test(customerText)) problems.push("customer says the order never arrived, but it is marked delivered (dispute)");

  // A denial must rest on a fact the code can see, never on the model alone.
  if (w.decision === "denied") {
    const s = order?.shipment;
    const sure = (vision?.confidence ?? 0) >= MIN_CONFIDENCE;
    const windowClosed = s?.status === "delivered" && s.daysSinceDelivery != null && s.daysSinceDelivery > RETURN_WINDOW_DAYS;
    const notDelivered = !!order && (!s || s.status !== "delivered");
    const visiblyUsed = !!vision?.ran && sure && vision.condition === "used_or_worn";
    const noPackaging = !!vision?.ran && sure && vision.originalPackaging === "no";
    const otherProduct = !!vision?.ran && sure && vision.matchesOrderedProduct === "no" && !vision.wrongItem;
    const noDefect = !!vision?.ran && sure && vision.damageKind === "none" && vision.condition === "new_unused";
    const mentionsWindow = /7[- ]day|within 7|seven days|window/i.test(`${w.policyClause} ${draft}`);
    if (mentionsWindow && !windowClosed) problems.push(`denial cites the 7-day window, but the request came ${s?.daysSinceDelivery ?? "an unknown number of"} day(s) after delivery`);
    const backed = w.intent === "damaged_or_defective" || w.intent === "wrong_item"
      ? windowClosed || visiblyUsed || noDefect || otherProduct
      : windowClosed || notDelivered || visiblyUsed || noPackaging || otherProduct || !!order?.cancelledInShopify;
    if (!backed) problems.push("denial is not backed by a checked fact (window, delivery, or a clear photo finding)");
  }

  return { ok: problems.length === 0, problems: [...new Set(problems)] };
}
