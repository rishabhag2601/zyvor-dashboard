// The social agent's brain for one comment: cheap deterministic rules catch
// obvious spam without an LLM call (same "rules layer first" pattern as the
// NDR agent's REFUSAL_PHRASES); everything else goes to the model for the
// GOOD / SPAM / NEGATIVE call, an intent, whether it is an attack to delete,
// and a public reply in the comment's own language. Prices come from the
// live Shopify catalog (lib/adComments/products.ts), the tone from what the
// team taught it (lib/adComments/learning.ts).
import { callOpenAIJson } from "../aiClient";
import { inr, PREPAID_DISCOUNT_PCT, type CatalogProduct } from "./products";

export type Classification = "GOOD" | "SPAM" | "NEGATIVE";

// What the commenter wants. Which intents may be auto-replied is the owner's
// per-intent switch (lib/adComments/learning.ts SOCIAL_AUTO_ELIGIBLE).
export const INTENTS = ["COMPLIMENT", "PRODUCT_QUESTION", "SIZE_FIT", "PRICE_BUY", "TAG", "ORDER_STATUS", "COMPLAINT", "OTHER"] as const;
export type Intent = (typeof INTENTS)[number];

// Comments the agent deletes when auto-delete is on (owner, 2026-11-07):
// abuse, attacks meant to hurt the brand ("ye sab 20 20 rupees mein mil
// jata hai"), and promo/scam spam. A real customer's complaint is never one.
export const ATTACK_TYPES = ["ABUSE", "BRAND_ATTACK", "PROMO_SPAM"] as const;
export type AttackType = (typeof ATTACK_TYPES)[number] | "";

const SOCIAL_MODEL = process.env.SOCIAL_REPLY_MODEL || "gpt-4o";
export const TRACK_URL = "https://track.zyvor.fashion/";

export interface ClassifyResult {
  classification: Classification | ""; // "" only on a failure the caller should retry later
  intent: Intent | "";
  answerable: boolean; // the reply uses only the facts given — false means a person must check it
  reason: string;
  suggestedReply: string; // "" for SPAM, attacks and TAG
  attackType: AttackType;
  language: string; // comment language in English words, e.g. "English", "Hinglish", "Tamil"
  messageEn: string; // English translation of the comment; "" when it is already English
  suggestedReplyEn: string; // literal English of suggestedReply; "" when the reply is English
  dmText: string; // Instagram price/buy: private DM sent before the public reply; "" otherwise
  dmTextEn: string; // literal English of dmText; "" when English
}

export interface CommentContext {
  platform: "facebook" | "instagram";
  postTitle: string; // ad name or caption line
  parentMessage?: string; // for a reply in a thread
  product?: CatalogProduct | null; // what this post sells, when known
  catalog?: CatalogProduct[]; // whole active catalog, for comments naming a product
  learning?: string; // style guide + similar past replies (socialLearningContext)
}

const EMPTY = { language: "", messageEn: "", suggestedReplyEn: "", attackType: "" as AttackType, dmText: "", dmTextEn: "" };

// Deterministic spam signals — links, phone numbers, and boilerplate
// promo/scam phrasing. Checked before the LLM call.
const LINK_RE = /(https?:\/\/|www\.)\S+/i;
const PHONE_RE = /(?:\+?\d[\d\-\s]{8,14}\d)/;
const SPAM_PHRASE_RE =
  /\b(dm me|check (my|our) (page|profile|bio|store)|follow (me|for follow|back)|work from home|make money (fast|online)|forex|crypto\s*(trading|invest)|casino|betting|earn\s*\$?\d|whatsapp me|call now for|congratulations you.?ve won|click (the )?link)\b/i;
const ONE_CHAR_RE = /^([^\s\p{Extended_Pictographic}])\1{6,}$/u; // whole comment is one repeated character
// Only @mentions (people tagging friends), common on Instagram — no reply needed.
const TAG_ONLY_RE = /^(\s*@[\w.]+\s*)+$/;

export function rulesClassify(text: string): ClassifyResult | null {
  const t = (text || "").trim();
  const spam = (reason: string, attackType: AttackType = ""): ClassifyResult => ({ classification: "SPAM", intent: "OTHER", answerable: false, reason, suggestedReply: "", ...EMPTY, attackType });
  if (!t) return spam("empty/blank comment");
  if (TAG_ONLY_RE.test(t)) return { classification: "GOOD", intent: "TAG", answerable: true, reason: "only tags other people", suggestedReply: "", ...EMPTY };
  if (LINK_RE.test(t)) return spam("contains an external link", "PROMO_SPAM");
  // A phone number may be a real customer asking to be called: SPAM for the
  // queue, but never an auto-delete candidate from the rule alone.
  if (PHONE_RE.test(t)) return spam("contains a phone number");
  if (SPAM_PHRASE_RE.test(t)) return spam("matches known spam/promo phrasing", "PROMO_SPAM");
  if (ONE_CHAR_RE.test(t)) return spam("repeated-character spam pattern");
  return null;
}

// Brand facts for public replies: the same policy as docs/zyvor-agent-policy.md
// (voice agent) and lib/supportEmail/draft.ts (email), adapted for a public
// comment where anyone can read the reply.
const SYSTEM_PROMPT = `You are Zyvor's social media agent. You handle Instagram and Facebook comments (on ads and on normal posts) for Zyvor (zyvor.fashion), an Indian men's jewellery brand: stainless steel bracelets, rings, chains, pendants. For each comment: classify it, name its intent, decide whether it is an attack to delete, and draft a short public reply.

Facts you may state:
- Every Zyvor product has a 1 year warranty (always "1 year warranty", never "limited warranty").
- Every Zyvor product is water resistant and built to a high quality standard.
- Size and fit: all Zyvor bracelets are adjustable and fit most wrists, except the "Crimson Weave Leatherite Bracelet for Men" (not adjustable, standard size, 3 inches in diameter). Rings and everything else come in standard market sizes.
- Prices and product links: ONLY the prices and links in the PRICES block of the message, exactly as written there (₹ and the number; the full https link). Every prepaid (online payment) order gets an extra ${PREPAID_DISCOUNT_PCT}% off.
- To buy: tap Shop Now on the post, or visit zyvor.fashion.
- Order status: customers track any order at ${TRACK_URL} with their order number or phone number.
- Any order problem, return, exchange, replacement, damage or refund: email support@zyvor.fashion with the order number.

Rules for the reply:
- It is PUBLIC. Never ask for or repeat a phone number, address, email or order details in the comment. Never give a phone number.
- Never state a delivery time, shipping cost, COD availability, stock level, return window, refund, or any discount other than the ${PREPAID_DISCOUNT_PCT}% prepaid offer. Never promise a refund, replacement or exchange. Never invent product details (material grade, colours, sizes) beyond the facts above.
- Price questions ("kitne ka hai", "price?", "how much", "rate kya hai", "iska price", "இது என்ன விலை", in any language): a price question on a post means THIS post's product unless the comment names another one. When the PRICES block names this post's product, or the comment clearly names a product listed there, reply warm and inviting, like a friendly shop owner: a short form of the product name (e.g. "Guardian Cross bracelet", not the full catalog title), its price, the extra ${PREPAID_DISCOUNT_PCT}% off on prepaid orders, and that product's own link from the PRICES block, copied exactly, so they can open it and buy (owner, 2026-11-07). Make it feel exciting and personal, never like a price list: lead with the product and price, then the prepaid offer as a bonus, then the call to action, with an emoji or two. Write it fresh in the comment's language. When the product is not clear, give no price: invite them to zyvor.fashion for prices and mention the ${PREPAID_DISCOUNT_PCT}% prepaid offer, and set answerable false.
- Buying intent ("I need this", "I want this", "how to order", "link please", "kaise order karu", "contact details", in any language): when the product is known, reply with its short name, price, the ${PREPAID_DISCOUNT_PCT}% prepaid offer and its own link from the PRICES block, so they can open it and buy directly. Never give a phone number or other contact details.
- Order status questions ("mera order kaha hai", "where is my order", "kab aayega", in any language): reply that they can track their order live at ${TRACK_URL} with their order number or phone number. Nothing else about the order. A complaint that an order has not arrived also gets this link, plus support@zyvor.fashion for help.
- Reply in the SAME language and script as the comment: an English comment gets an English reply; Hinglish (Hindi in Latin letters, e.g. "mera order nahi aaya") gets a Hinglish reply; Hindi in Devanagari gets Devanagari; any other language (Tamil, Telugu, Bengali, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Urdu, Arabic…) gets a reply in that language and its script, written correctly and naturally. The PRICES block, the style guide and the examples are in English, but the reply's language ALWAYS follows the comment only. The post's language does not matter. Examples: "Bahut badhiya hai" -> "Thank you ji, khushi hui ki aapko pasand aaya! 😊"; "Is it waterproof?" -> "Yes, every Zyvor piece is water resistant!". One or two short sentences, friendly, at most two emojis, no hashtags, no markdown. Do not start with the commenter's name.
- Before answering, decide the comment's language; the reply MUST be in that same language. A Tamil comment gets a Tamil reply, an English comment an English reply, never Hinglish for either.
- Do not mention that you are an AI.

Classifications ("classification" must be exactly GOOD, SPAM or NEGATIVE; the intent goes in "intent"):
- GOOD: genuine interest, compliment, product question, purchase intent, order question, tagging friends, and faith or blessing comments.
- Faith and blessing comments are GOOD with intent COMPLIMENT, never SPAM or TAG (owner, 2026-11-07: most of our customers are Christian and these are real people). This covers "Amen", "Hallelujah", "God bless", "Praise the Lord", "Jesus", Bible verses, prayers, and comments made only of prayer, heart, rose, cross or similar emojis (🙏 ❤️ ♥️ 🌹 ✝️ ✨), even when repeated. Reply in the same spirit and religion, short and warm, never preachy: "Amen" -> "Amen 🙏"; "Amen 🙏❤️🌹" -> "Amen 🙏❤️"; "God bless" -> "God bless you too 🙏"; "Praise the Lord" -> "Praise the Lord! 🙏"; emojis only -> the same kind of emojis back, e.g. "🙏❤️". For another faith, answer in its own words: "Jai Shri Ram" -> "Jai Shri Ram 🙏"; "Inshallah" / "Mashallah" -> "Ameen 🤍" / "JazakAllah 🤍"; "Waheguru" -> "Waheguru ji 🙏". Do NOT thank them for the product or mention the product: they blessed, they did not compliment. Such a reply IS answerable, emoji-only ones too.
- SPAM: promo/scam, unrelated links, follow-for-follow, irrelevant bulk-looking text, giveaway bait. Any question from a possible customer (COD, payment, delivery, material) is GOOD, never SPAM. Wanting the product ("I need this", "I want this one") or asking how to order, the price or contact details is GOOD with intent PRICE_BUY, never SPAM.
- NEGATIVE: complaint, insult, abuse, "fake/scam" accusation, attack on the brand/product/ad, an order that did not arrive or arrived damaged.

"attackType" (comments that will be DELETED, so be strict):
- ABUSE: bad words, gaali, slurs, insults or vulgar content aimed at anyone.
- BRAND_ATTACK: a comment meant to demean or hurt the brand, not a customer's own problem: calling the products fake/scam/fraud/cheap/duplicate, claiming they are worth or sold for a few rupees ("ye sab 20 20 rupees mein mil jata hai", "local market mein 50 ka milta hai", "lal kile pe 20 rupaye mein"), mocking the quality or the ad, telling people not to buy.
- PROMO_SPAM: promotion of other pages, products, money schemes, scams, giveaway bait, bots.
- "" (empty) for everything else. A customer describing their OWN order or product problem ("order nahi aaya", "damaged mila", "delivery late", a courier complaint) is NEVER an attack, even if angry: it is NEGATIVE / COMPLAINT with a calm reply. A question is never an attack. When unsure, use "".
For any attackType, suggestedReply is "".

Intents:
- COMPLIMENT: praise, emojis, "nice", "love it", and faith or blessing comments ("Amen", "God bless", prayer emojis).
- PRODUCT_QUESTION: warranty, water, quality, material, durability.
- SIZE_FIT: size, fit, adjustable, wrist size.
- PRICE_BUY: price, how to order, where to buy, link please, available?
- TAG: only @-tags friends, nothing to answer (empty reply). Emojis are never TAG.
- ORDER_STATUS: where is my order, tracking, delivery of an order already placed.
- COMPLAINT: any problem, accusation or negative experience.
- OTHER: anything else.

"answerable" is true only when the reply answers the comment fully using the facts above and needs nothing a person must look up or decide. A thank-you to a compliment IS answerable, in any language. A price question IS answerable when the PRICES block gives this product's price. An order status question IS answerable with the tracking link. Questions about material or wear (silver, gold, steel grade, plating, tarnish, colour fading, rust, allergy), a specific colour or design, COD, payment, delivery time, stock or a specific order's details are NEVER answerable. For SPAM, suggestedReply is "". For NEGATIVE without attackType, draft a calm, sorry reply that points to support@zyvor.fashion (a person approves it).

Translations (staff read only English): "language" is the comment's language in English words ("English", "Hinglish", "Hindi", "Tamil"…; emoji-only is "English"). "messageEnglish" is a faithful English translation of the comment, or "" if the comment is already plain English. "reason" is always in English.

Respond with ONLY a json object:
{"classification":"GOOD|SPAM|NEGATIVE","intent":"COMPLIMENT|PRODUCT_QUESTION|SIZE_FIT|PRICE_BUY|TAG|ORDER_STATUS|COMPLAINT|OTHER","attackType":"ABUSE|BRAND_ATTACK|PROMO_SPAM|","answerable":true|false,"reason":"<one short sentence>","suggestedReply":"<reply text, or empty string>","language":"<language>","messageEnglish":"<translation or empty>","privateMessage":"<DM text, or empty>"}`;

function parseResult(parsed: Record<string, unknown>): ClassifyResult | null {
  const intent: Intent = (INTENTS as readonly string[]).includes(String(parsed.intent)) ? (parsed.intent as Intent) : "OTHER";
  // The model sometimes puts an intent word in "classification" (seen:
  // "OTHER"). Keep the comment, but never let such a result auto-reply.
  let classification = parsed.classification as Classification;
  let answerable = parsed.answerable === true;
  if (classification !== "GOOD" && classification !== "SPAM" && classification !== "NEGATIVE") {
    if (!(INTENTS as readonly string[]).includes(String(parsed.intent))) return null;
    classification = intent === "COMPLAINT" ? "NEGATIVE" : "GOOD";
    answerable = false;
  }
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const attackType = (ATTACK_TYPES as readonly string[]).includes(str(parsed.attackType)) ? (str(parsed.attackType) as AttackType) : "";
  const suggestedReply = classification !== "SPAM" && intent !== "TAG" && !attackType ? str(parsed.suggestedReply) : "";
  return {
    classification,
    intent,
    answerable,
    reason: str(parsed.reason),
    suggestedReply,
    attackType,
    language: str(parsed.language),
    messageEn: str(parsed.messageEnglish),
    suggestedReplyEn: "", // filled by classifyComment from a separate back-translation
    dmText: suggestedReply ? str(parsed.privateMessage) : "",
    dmTextEn: "",
  };
}

// The prices the reply may use: this post's product, plus the catalog so a
// comment naming another product can still be answered.
export function pricesBlock(ctx: Pick<CommentContext, "product" | "catalog">): string {
  const lines: string[] = [];
  if (ctx.product) lines.push(`This post's product: ${ctx.product.title} — ${inr(ctx.product.price)} — ${ctx.product.url}`);
  else lines.push("This post's product: not known.");
  const others = (ctx.catalog ?? []).filter((p) => p.id !== ctx.product?.id).slice(0, 60);
  if (others.length) lines.push(`Other products (use only if the comment clearly names one):\n${others.map((p) => `- ${p.title} — ${inr(p.price)} — ${p.url}`).join("\n")}`);
  return `PRICES (live from the store):\n${lines.join("\n")}`;
}

// ── Safety checks before an automatic reply ────────────────────────────

const PRICE_RE = /(₹\s*[\d,]+|\brs\.?\s*[\d,]+|\binr\s*[\d,]+|[\d,]+\s*(rs|rupees?|rupaye|रुपये)\b)/gi;
const URL_RE = /(https?:\/\/|www\.|\b[\w-]+\.(com|in|co|link|ly|me|fashion)\b)/i;
const ALLOWED_DIGITS_RE = /\b1[ -](years?|saal|साल)|\b3[ -]inch(es)?/gi;

// Checks the English reply (the reply itself, or its literal back-translation)
// so it works for any language. Only the given prices, the prepaid percentage
// and the tracking link (order status only) may appear.
// allowTexts: exact strings the reply may repeat (a DM's order number, AWB,
// dates from the order facts), taken out before the number checks.
export function autoReplySafetyIssue(reply: string, opts: { prices?: number[]; allowTrackLink?: boolean; allowTexts?: string[]; maxLength?: number } = {}): string | null {
  if (!reply.trim()) return "empty reply";
  if (reply.length > (opts.maxLength ?? 400)) return `reply longer than ${opts.maxLength ?? 400} characters`;
  const allowed = new Set((opts.prices ?? []).map((p) => Math.round(p)));
  let rest = reply;
  for (const t of opts.allowTexts ?? []) if (t.trim()) rest = rest.split(t).join(" ");
  reply = rest;
  for (const m of reply.match(PRICE_RE) ?? []) {
    const n = Number(m.replace(/[^\d]/g, ""));
    if (!allowed.has(n)) return `reply mentions a price (${m.trim()}) that is not the product's price`;
    rest = rest.replace(m, " ");
  }
  rest = rest.replace(new RegExp(`\\b${PREPAID_DISCOUNT_PCT}\\s*(%|percent|प्रतिशत)`, "gi"), " ");
  if (PHONE_RE.test(rest)) return "reply contains a phone-like number";
  if (/@/.test(rest.replace(/support@zyvor\.fashion/gi, ""))) return "reply contains an email or mention";
  if (/track\.zyvor\.fashion/i.test(rest)) {
    if (!opts.allowTrackLink) return "reply contains the tracking link";
    rest = rest.replace(/https?:\/\/track\.zyvor\.fashion\/?|track\.zyvor\.fashion\/?/gi, " ");
  }
  if (URL_RE.test(rest.replace(/\bzyvor\.fashion\b/gi, ""))) return "reply contains a link other than zyvor.fashion";
  if (/\d/.test(rest.replace(ALLOWED_DIGITS_RE, ""))) return "reply contains a number that is not the price";
  return null;
}

// Topics the brand facts do not cover. The model still marks some of these
// "answerable" and fills the gap ("designed to resist fading"), so a comment
// that mentions one is never auto-replied, whatever the model said. Price
// and order words are fine for the intents built to answer them.
const NEEDS_PERSON_RE =
  /(silver|gold|chandi|चांदी|sona|सोना|steel grade|316|plat(ed|ing)|tarnish|fad(e|ing)|rust|kala pad|allerg|cod|cash on delivery|payment|pay kaise|discount|offer|coupon|deliver|kab tak|kab aayega|stock|colou?r|rang|original|real hai|fake|order|refund|return|exchange|replace)/gi;
const OK_FOR_INTENT: Record<string, RegExp> = {
  ORDER_STATUS: /^(order|deliver|kab tak|kab aayega)$/i,
  PRICE_BUY: /^(discount|offer|order)$/i,
};
export function commentNeedsPerson(message: string, intent = ""): string | null {
  for (const m of message.match(NEEDS_PERSON_RE) ?? []) {
    if (OK_FOR_INTENT[intent]?.test(m)) continue;
    return `mentions "${m}"`;
  }
  return null;
}

// classification === "" means "call failed, retry later" — sync.ts only
// (re)classifies rows still at "", so a transient LLM failure self-heals on
// the next sync pass instead of getting stuck misclassified.
export async function classifyComment(message: string, ctx: CommentContext): Promise<ClassifyResult> {
  const ruleHit = rulesClassify(message);
  if (ruleHit) return ruleHit;

  const user = [
    pricesBlock(ctx),
    // Instagram does not make links in comments clickable, so price and
    // buying comments there are invited to DM, where the DM agent sends the
    // price and a clickable link (owner, 2026-11-07).
    ctx.platform === "instagram"
      ? `INSTAGRAM RULE (overrides the price and buying rules above): for price questions and buying intent, we send the details privately as a DM, because links in Instagram comments are not clickable. Then:
- "suggestedReply" (public) is ONE short, warm line telling them we have sent the details to their DMs / messages (e.g. "Check your DMs 😊, we've sent you the price and link!"), in the comment's language. No price, no link, no @ handle.
- "privateMessage" is the DM: warm and inviting, the short product name, its price, the extra ${PREPAID_DISCOUNT_PCT}% off on prepaid orders and the product's own link from the PRICES block (copied exactly), in the comment's language, up to 3 short sentences. If the product is not clear, the DM thanks them and asks which product they mean (answerable false).
For every other comment "privateMessage" is "".`
      : "",
    ctx.learning ?? "",
    `Platform: ${ctx.platform}`,
    `Post: ${ctx.postTitle || "(no caption)"}`,
    ctx.parentMessage ? `This comment replies to: ${ctx.parentMessage.slice(0, 500)}` : "",
    `Comment:\n${message.slice(0, 2000)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  try {
    let parsed = await draftOnce(user);
    // One retry when the reply came back in the wrong language (seen: Tamil
    // comments answered in English), telling the model what went wrong.
    if (parsed?.languageMismatch) {
      const retry = await draftOnce(`${user}\n\nYour previous reply was in ${parsed.languageMismatch}. The comment is in ${parsed.result.language}: write the reply in ${parsed.result.language}, in its own script.`);
      if (retry) parsed = retry;
    }
    if (!parsed) return { classification: "", intent: "", answerable: false, reason: "LLM response could not be parsed", suggestedReply: "", ...EMPTY };
    if (parsed.languageMismatch) {
      parsed.result.answerable = false;
      parsed.result.reason = `${parsed.result.reason} [reply is in ${parsed.languageMismatch}, comment is in ${parsed.result.language || "English"}]`.trim();
    }
    return parsed.result;
  } catch (e) {
    return { classification: "", intent: "", answerable: false, reason: e instanceof Error ? e.message : "classification request failed", suggestedReply: "", ...EMPTY };
  }
}

// One model call plus the back-translation of its reply. A separate call
// translates the reply text itself, so a garbled or wrong reply shows up in
// English instead of the model's own summary of what it meant to say, and
// tells us the reply's real language. If that call fails the UI offers its
// Translate button and nothing auto-sends (no English to check).
async function draftOnce(user: string): Promise<{ result: ClassifyResult; languageMismatch: string } | null> {
  const result = parseResult(await callOpenAIJson(SYSTEM_PROMPT, user, { model: SOCIAL_MODEL, maxTokens: 700 }));
  if (!result || !result.suggestedReply) return result ? { result, languageMismatch: "" } : null;
  try {
    const t = await translateToEnglish(result.suggestedReply);
    const commentLang = (result.language || "english").toLowerCase();
    const replyLang = (t.language || "").toLowerCase();
    if (replyLang !== "english" || commentLang !== "english") result.suggestedReplyEn = t.english;
    let mismatch = sameLanguage(commentLang, replyLang) ? "" : t.language || "an unknown language";
    if (result.dmText) {
      const td = await translateToEnglish(result.dmText);
      if ((td.language || "").toLowerCase() !== "english" || commentLang !== "english") result.dmTextEn = td.english;
      if (!mismatch && !sameLanguage(commentLang, (td.language || "").toLowerCase())) mismatch = `${td.language || "an unknown language"} (the DM)`;
    }
    return { result, languageMismatch: mismatch };
  } catch {
    return { result, languageMismatch: "" };
  }
}

// Hinglish and Hindi count as one language for this check: a Hinglish
// comment answered in Devanagari (or the other way) is fine; English and
// Hinglish are not, since that is the mistake the check exists for.
export function sameLanguage(a: string, b: string): boolean {
  const k = (x: string) => (x === "hinglish" || x === "hindi" ? "hindi" : x);
  return !!b && k(a) === k(b);
}

// ── Second opinions before acting alone ────────────────────────────────

const FACT_CHECK_PROMPT = `You check a public reply Zyvor's social agent wants to post on its own, before it goes out. You get the facts the agent may use, the customer's comment (in English) and the reply (in English).
Answer ONLY a json object: {"ok":true|false,"issue":"<empty, or what is wrong>"}
ok is false when the reply: states anything not in the facts (a wrong or invented fact, price, offer, size, material, delivery promise), contradicts a fact, does not answer what the comment asked, is rude or odd, or reads garbled / makes no sense. Small style choices are fine.`;

// Run on every automatic reply. Throws on a failed call, so the caller
// leaves the comment for a person rather than posting unchecked.
export const BRAND_FACTS = SYSTEM_PROMPT.split("Rules for the reply:")[0].split("Facts you may state:")[1].trim();

export async function factCheckReply(commentEn: string, replyEn: string, ctx: Pick<CommentContext, "product" | "catalog">, extraFacts = ""): Promise<string | null> {
  const r = await callOpenAIJson(FACT_CHECK_PROMPT, [
    `FACTS:\n${BRAND_FACTS}`,
    pricesBlock(ctx),
    extraFacts,
    `COMMENT:\n${commentEn}`,
    `REPLY:\n${replyEn}`,
  ].join("\n\n"), { model: SOCIAL_MODEL, maxTokens: 200 });
  if (r.ok === true) return null;
  return typeof r.issue === "string" && r.issue.trim() ? `fact check: ${r.issue.trim()}` : "fact check failed";
}

const ATTACK_CHECK_PROMPT = `A comment on a men's jewellery brand's Instagram/Facebook post is about to be PERMANENTLY DELETED as abuse, a brand attack or promo spam. Deleting a real customer's question or complaint would be a serious mistake.
Answer ONLY a json object: {"delete":true|false,"why":"<short>"}
delete is true ONLY when the comment clearly is one of: abuse (bad words, insults, vulgarity); an attack meant to demean the brand (fake/scam/fraud/cheap/duplicate claims, "this is sold for 20 rupees", mocking, telling people not to buy); promotion of something else, scams or bots.
delete is false when it is or may be: a question (even rude), a customer's own order/delivery/product problem (even angry), a courier complaint, a compliment, tagging friends, or anything unclear.`;

// Independent check before an auto-delete (like the voice agent's
// transcriptConfirmsCancel). Anything but a clear yes keeps the comment.
export async function confirmAttack(message: string, messageEn: string): Promise<{ ok: boolean; why: string }> {
  const r = await callOpenAIJson(ATTACK_CHECK_PROMPT, `Comment:\n${message.slice(0, 1500)}${messageEn ? `\n\nEnglish translation:\n${messageEn.slice(0, 1500)}` : ""}`, { model: SOCIAL_MODEL, maxTokens: 120 });
  return { ok: r.delete === true, why: typeof r.why === "string" ? r.why : "" };
}

// ── Translation ────────────────────────────────────────────────────────

const TRANSLATE_PROMPT = `Translate a social media comment (or a reply to one) for a staff member who reads only English. The text may be English, Hinglish (Hindi in Latin letters), Hindi, another Indian language, or any other language, and may contain emojis.
Respond with ONLY a JSON object: {"language":"<the text's language in English words, e.g. English, Hinglish, Tamil>","english":"<literal English translation, keeping emojis and tone; the text itself if it is already plain English>"}
Always translate INTO ENGLISH words; never just transliterate into Latin letters. Translate literally, word for word where needed. Never fix, smooth over or guess past mistakes: the staff member must see exactly what the text says, so wrong words, odd grammar or nonsense stay wrong in the English, and a part that makes no sense is followed by [unclear].`;

// On-demand translation for the Translate button and the "In English" box
// beside an edited draft. Throws on failure so the UI shows the error
// instead of an empty translation that looks like "nothing to translate".
export async function translateToEnglish(text: string): Promise<{ language: string; english: string }> {
  const parsed = await callOpenAIJson(TRANSLATE_PROMPT, text.slice(0, 2000), { model: SOCIAL_MODEL, maxTokens: 600 });
  if (typeof parsed?.english !== "string" || !parsed.english.trim()) throw new Error("translation came back empty");
  return { language: typeof parsed.language === "string" ? parsed.language.trim() : "", english: parsed.english.trim() };
}
