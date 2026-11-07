// The Instagram DM agent (owner, 2026-11-07): drafts a private reply to the
// customer's latest messages, in their language, with the real order status
// from the brand DB. It reuses the support Order Desk (lookupOrders: order
// number / phone / AWB from the chat, graded strong / medium / weak), the
// comments agent's live prices and brand facts, and the same literal
// back-translation + language check. It never sends anything itself.
import { callOpenAIJson } from "../aiClient";
import { lookupOrders, type OrderRecord } from "../supportAgents/lookup";
import type { StoreId } from "../stores";
import { BRAND_FACTS, pricesBlock, sameLanguage, translateToEnglish, TRACK_URL } from "../adComments/classify";
import { PREPAID_DISCOUNT_PCT, type CatalogProduct } from "../adComments/products";
import { UNSUPPORTED_ATTACHMENT } from "./graph";

const DM_MODEL = process.env.SOCIAL_REPLY_MODEL || "gpt-4o";

export const DM_INTENTS = ["GREETING", "COMPLIMENT", "PRODUCT_QUESTION", "SIZE_FIT", "PRICE_BUY", "ORDER_STATUS", "RETURN_REFUND", "COMPLAINT", "OTHER"] as const;
export type DmIntent = (typeof DM_INTENTS)[number];

export interface ThreadMessage { fromMe: boolean; text: string; attachments: { type: string }[]; createdTime: Date }

export interface DmDraft {
  reply: string;
  replyEn: string; // literal English of reply; "" when the reply is English
  intent: DmIntent;
  language: string;
  answerable: boolean;
  reason: string;
  abusive: boolean;
  orders: OrderRecord[];
  orderFacts: string; // what the agent was told about the orders (also used by the fact check)
  allowTexts: string[]; // order numbers, AWBs and dates the reply may repeat
}

const SYSTEM_PROMPT = `You are Zyvor's Instagram direct-message agent. Zyvor (zyvor.fashion) is an Indian men's jewellery brand: stainless steel bracelets, rings, chains, pendants. You read a private chat with one customer and draft the next reply to their latest message(s).

Facts you may state:
${BRAND_FACTS}

Rules:
- Use ONLY the facts above, the PRICES block and the ORDER FACTS block. Never invent an order status, date, courier, price, offer, policy or product detail.
- Order questions ("mera order kaha hai", "kab aayega", "where is my order", in any language): when ORDER FACTS has a match marked SHAREABLE, tell them the status in plain words (shipped / in transit / out for delivery / delivered / not shipped yet / returning to us), the courier and AWB if there is one, and the expected delivery date if given, plus the tracking link ${TRACK_URL}. When there is no shareable match, politely ask for their order number (e.g. ZYV-4598 or #4192) or the phone number used for the order, and mention they can also track at ${TRACK_URL}. Never share a customer's address, phone or email.
- Price questions: as for comments — if the product is clear (named, or the PRICES block says which), give the short product name, its price, the extra ${PREPAID_DISCOUNT_PCT}% off on prepaid orders and that product's own link from the PRICES block (copied exactly), warm and inviting. If the product is not clear, ask which product they mean (they can share the post) and mention the prepaid offer; answerable false.
- Returns, exchanges, refunds, damaged or wrong items: be kind, and ask them to email support@zyvor.fashion with the order number and photos so the team can help. Never promise a refund, replacement or exchange. answerable false.
- Greetings only ("hi", "hello"): greet back and ask how you can help.
- Messages that are only a shared post, story reply or photo with no words: if it is clearly about a product, ask what they would like to know about it; answerable false.
- Abuse, bad words, attacks on the brand ("fake", "scam", "20 rupees mein milta hai") or promo spam: abusive true, reply "".
- Reply in the SAME language and script as the customer's latest message(s): English → English, Hinglish → Hinglish, Hindi → Devanagari, any other language → that language in its own script, written correctly and naturally. The fact blocks are in English; the reply's language ALWAYS follows the customer.
- Private chat: friendly and helpful, up to 3 short sentences, at most two emojis, no markdown. Do not repeat what was already said earlier in the chat. Do not mention that you are an AI.

"answerable" is true only when the reply fully answers using the facts given and needs nothing a person must check or decide. An order question answered from a SHAREABLE match IS answerable; so is asking for the order number or phone when there is no shareable match.

Respond with ONLY a json object:
{"intent":"${DM_INTENTS.join("|")}","abusive":true|false,"answerable":true|false,"reason":"<one short sentence in English>","reply":"<reply, or empty>","language":"<customer's language in English words>"}`;

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
}

// The order facts the model may use. Only medium / strong matches are
// SHAREABLE (an order number, phone or AWB the customer gave): a name-only
// match could be someone else's order.
function orderFactsOf(orders: OrderRecord[]): { text: string; allowTexts: string[] } {
  if (!orders.length) return { text: "ORDER FACTS: no order found from what the customer wrote.", allowTexts: [] };
  const allow: string[] = [];
  const lines = orders.map((o) => {
    if (o.verification === "weak") return `- An order matched only by name: NOT SHAREABLE (ask for the order number).`;
    const num = o.orderName.replace(/^#/, "");
    allow.push(o.orderName, num, `#${num}`, `ZYV-${num}`);
    const s = o.shipment;
    const parts = [
      `- Order ${o.orderName} (SHAREABLE): placed ${fmtDate(o.placedAt)}, items: ${o.items.map((i) => `${i.quantity} × ${i.title}`).join(", ") || "unknown"}, payment: ${o.payment}${o.cancelledInShopify ? ", CANCELLED" : ""}.`,
    ];
    allow.push(fmtDate(o.placedAt));
    if (!s) parts.push("  Shipment: not created yet (not shipped).");
    else {
      parts.push(`  Shipment status: ${s.status || "unknown"}${s.courier ? `, courier ${s.courier}` : ""}${s.awb ? `, AWB ${s.awb}` : ""}.`);
      if (s.awb) allow.push(s.awb);
      if (s.expectedDelivery) { parts.push(`  Expected delivery: ${fmtDate(s.expectedDelivery)}.`); allow.push(fmtDate(s.expectedDelivery)); }
      if (s.deliveredAt) { parts.push(`  Delivered: ${fmtDate(s.deliveredAt)}.`); allow.push(fmtDate(s.deliveredAt)); }
      if (s.rtoDelivered) parts.push("  Returned to us (RTO).");
      const last = s.lastScans[0];
      if (last) parts.push(`  Latest courier scan: ${last.status}${last.location ? ` at ${last.location}` : ""} (${last.time}).`);
    }
    return parts.join("\n");
  });
  return { text: `ORDER FACTS (from our database):\n${lines.join("\n")}`, allowTexts: allow.filter(Boolean) };
}

function transcript(thread: ThreadMessage[]): string {
  return thread
    .slice(-14)
    .map((m) => `${m.fromMe ? "Zyvor" : "Customer"}: ${m.text || ""}${m.attachments.length ? ` [${m.attachments.map((a) => (a.type === UNSUPPORTED_ATTACHMENT ? "shared an Instagram post or ad we cannot see" : a.type)).join(", ")}]` : ""}`)
    .join("\n");
}

export async function draftDmReply(
  brand: StoreId,
  thread: ThreadMessage[], // oldest first
  // product: what the ad / post this customer recently commented on sells, so
  // "price?" after "DM us for the price" gets that product.
  // adProducts: what our running ads sell, for a customer who shared a post
  // or ad Instagram does not show us.
  ctx: { catalog: CatalogProduct[]; learning: string; product?: CatalogProduct | null; adProducts?: CatalogProduct[] }
): Promise<DmDraft> {
  const customerText = thread.filter((m) => !m.fromMe).map((m) => m.text).filter(Boolean).join("\n");
  const lastAt = thread[thread.length - 1]?.createdTime ?? new Date();
  const lookup = await lookupOrders(brand, { fromAddress: "", fromName: "", subject: "Instagram DM", text: customerText, asOf: lastAt });
  const facts = orderFactsOf(lookup.orders);
  const user = [
    pricesBlock({ product: ctx.product ?? null, catalog: ctx.catalog }) +
      (ctx.product ? "\n(\"This post's product\" is the product of the post this customer recently commented on. Comment replies invite people to DM for the price and link, so a price or buying question that names no product means this one.)" : "") +
      (!ctx.product && ctx.adProducts?.length
        ? `\nSHARED POST: the customer shared an Instagram post or ad that Instagram does not show us. Our running ads sell: ${ctx.adProducts.map((p) => p.title).join("; ")}. If that is one product, a price or buying question about "this" means it. If it is several, give each one's short name and price in one line and ask which one they mean (answerable false); send no link until they say.`
        : ""),
    facts.text + (lookup.aiError ? `\n(Note: identifier reading partly failed: ${lookup.aiError})` : ""),
    ctx.learning,
    `CHAT (oldest first; answer the customer's latest message):\n${transcript(thread)}`,
  ].filter(Boolean).join("\n\n");

  const once = async (prompt: string) => {
    const r = await callOpenAIJson(SYSTEM_PROMPT, prompt, { model: DM_MODEL, maxTokens: 600 });
    const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const intent = (DM_INTENTS as readonly string[]).includes(str(r.intent)) ? (str(r.intent) as DmIntent) : "OTHER";
    const abusive = r.abusive === true;
    const reply = abusive ? "" : str(r.reply);
    let replyEn = "";
    let mismatch = "";
    const language = str(r.language);
    if (reply) {
      // Literal back-translation: the English shown to staff and checked by
      // the safety rules, and the reply's real language.
      try {
        const t = await translateToEnglish(reply);
        const cl = (language || "english").toLowerCase();
        const rl = (t.language || "").toLowerCase();
        if (rl !== "english" || cl !== "english") replyEn = t.english;
        if (!sameLanguage(cl, rl)) mismatch = t.language || "an unknown language";
      } catch {
        replyEn = "";
      }
    }
    return { intent, abusive, reply, replyEn, mismatch, language, answerable: r.answerable === true && !abusive, reason: str(r.reason) };
  };

  let d = await once(user);
  if (d.mismatch) {
    const retry = await once(`${user}\n\nYour previous reply was in ${d.mismatch}. The customer writes in ${d.language}: write the reply in ${d.language}, in its own script.`);
    d = retry;
  }
  if (d.mismatch) {
    d.answerable = false;
    d.reason = `${d.reason} [reply is in ${d.mismatch}, customer writes in ${d.language || "English"}]`.trim();
  }
  return {
    reply: d.reply,
    replyEn: d.replyEn,
    intent: d.intent,
    language: d.language,
    answerable: d.answerable,
    reason: d.reason,
    abusive: d.abusive,
    orders: lookup.orders,
    orderFacts: facts.text,
    allowTexts: facts.allowTexts,
  };
}
