// Two-layer comment classifier: cheap deterministic rules catch obvious spam
// without spending an LLM call (same "rules layer first" pattern as the NDR
// agent's REFUSAL_PHRASES); everything else goes to gpt-4o-mini (already
// funded/used for the AI ticket-draft agent — see lib/aiClient.ts) for the
// GOOD / SPAM / NEGATIVE call, an intent, and a suggested public reply.
import { callOpenAI } from "../aiClient";

export type Classification = "GOOD" | "SPAM" | "NEGATIVE";

// What the commenter wants. Only AUTO_REPLY_INTENTS can ever be answered
// without a person (and only when the model says the facts below cover it).
export const INTENTS = ["COMPLIMENT", "PRODUCT_QUESTION", "SIZE_FIT", "PRICE_BUY", "TAG", "ORDER_STATUS", "COMPLAINT", "OTHER"] as const;
export type Intent = (typeof INTENTS)[number];
export const AUTO_REPLY_INTENTS: ReadonlySet<string> = new Set(["COMPLIMENT", "PRODUCT_QUESTION", "SIZE_FIT", "PRICE_BUY"]);

export interface ClassifyResult {
  classification: Classification | ""; // "" only on a failure the caller should retry later
  intent: Intent | "";
  answerable: boolean; // the reply uses only the facts below — false means a person must check it
  reason: string;
  suggestedReply: string; // "" for SPAM and TAG
  language: string; // comment language in English words, e.g. "English", "Hinglish", "Tamil"
  messageEn: string; // English translation of the comment; "" when it is already English
  suggestedReplyEn: string; // English meaning of suggestedReply; "" when the reply is English
}

export interface CommentContext {
  platform: "facebook" | "instagram";
  postTitle: string; // ad name or caption line, so "price?" has something to refer to
  parentMessage?: string; // for a reply in a thread
}

// Deterministic spam signals — links, phone numbers, and boilerplate
// promo/scam phrasing. Checked before the LLM call; a hit here skips the LLM
// entirely (cheaper, and these are unambiguous enough not to need judgment).
const LINK_RE = /(https?:\/\/|www\.)\S+/i;
const PHONE_RE = /(?:\+?\d[\d\-\s]{8,14}\d)/;
const SPAM_PHRASE_RE =
  /\b(dm me|check (my|our) (page|profile|bio|store)|follow (me|for follow|back)|work from home|make money (fast|online)|forex|crypto\s*(trading|invest)|casino|betting|earn\s*\$?\d|whatsapp me|call now for|congratulations you.?ve won|click (the )?link)\b/i;
const ONE_CHAR_RE = /^([^\s\p{Extended_Pictographic}])\1{6,}$/u; // whole comment is one repeated character, e.g. "aaaaaaaa"
// Only @mentions (people tagging friends), common on Instagram — no reply needed.
const TAG_ONLY_RE = /^(\s*@[\w.]+\s*)+$/;

export function rulesClassify(text: string): ClassifyResult | null {
  const t = (text || "").trim();
  const spam = (reason: string): ClassifyResult => ({ classification: "SPAM", intent: "OTHER", answerable: false, reason, suggestedReply: "", language: "", messageEn: "", suggestedReplyEn: "" });
  if (!t) return spam("empty/blank comment");
  if (TAG_ONLY_RE.test(t)) return { classification: "GOOD", intent: "TAG", answerable: true, reason: "only tags other people", suggestedReply: "", language: "", messageEn: "", suggestedReplyEn: "" };
  if (LINK_RE.test(t)) return spam("contains an external link");
  if (PHONE_RE.test(t)) return spam("contains a phone number");
  if (SPAM_PHRASE_RE.test(t)) return spam("matches known spam/promo phrasing");
  if (ONE_CHAR_RE.test(t)) return spam("repeated-character spam pattern");
  return null;
}

// Brand facts for public replies: the same policy as docs/zyvor-agent-policy.md
// (voice agent) and lib/supportEmail/draft.ts (email), adapted for a public
// comment where anyone can read the reply.
const SYSTEM_PROMPT = `You moderate Instagram and Facebook comments (on ads and on normal posts) for Zyvor (zyvor.fashion), an Indian men's jewellery brand: stainless steel bracelets, rings, chains, pendants. Classify each comment, name its intent, and draft a short public reply.

Facts you may state:
- Every Zyvor product has a 1 year warranty (always "1 year warranty", never "limited warranty").
- Every Zyvor product is water resistant and built to a high quality standard.
- Size and fit: all Zyvor bracelets are adjustable and fit most wrists, except the "Crimson Weave Leatherite Bracelet for Men" (not adjustable, standard size, 3 inches in diameter). Rings and everything else come in standard market sizes.
- To buy, or to see the current price and offers: tap Shop Now on the post, or visit zyvor.fashion.
- Order status: customers can track any order at https://track.zyvor.fashion/ with their order number or phone number.
- Any order problem, return, exchange, replacement, damage or refund: email support@zyvor.fashion with the order number.

Rules for the reply:
- It is PUBLIC. Never ask for or repeat a phone number, address, email or order details in the comment. Never give a phone number.
- Never state a price, discount, offer, stock level, delivery time, shipping cost, COD availability, return window or refund. Never promise a refund, replacement or exchange. Never invent product details (material grade, colours, sizes) beyond the facts above.
- Reply in the SAME language and script as the comment: an English comment gets an English reply; Hinglish (Hindi in Latin letters, e.g. "mera order nahi aaya") gets a Hinglish reply; Hindi in Devanagari gets Devanagari; any other language (Tamil, Telugu, Bengali, Marathi, Gujarati, Kannada, Malayalam, Punjabi, Urdu, Arabic…) gets a reply in that language and its script. The post's language does not matter. Examples: "Bahut badhiya hai" -> "Thank you ji, khushi hui ki aapko pasand aaya! 😊"; "Is it waterproof?" -> "Yes, every Zyvor piece is water resistant!". One or two short sentences, friendly, at most one emoji, no hashtags, no markdown. Do not start with the commenter's name.
- Do not mention that you are an AI.

Classifications ("classification" must be exactly GOOD, SPAM or NEGATIVE; the intent goes in "intent"):
- GOOD: genuine interest, compliment, product question, purchase intent, order question, tagging friends.
- SPAM: promo/scam, unrelated links, follow-for-follow, irrelevant bulk-looking text, giveaway bait. Any question from a possible customer (COD, payment, delivery, material) is GOOD, never SPAM. Wanting the product ("I need this", "I want this one") or asking how to order, the price or contact details is GOOD with intent PRICE_BUY, never SPAM.
- NEGATIVE: complaint, insult, abuse, "fake/scam" accusation, attack on the brand/product/ad, an order that did not arrive or arrived damaged.

Intents:
- COMPLIMENT: praise, emojis, "nice", "love it".
- PRODUCT_QUESTION: warranty, water, quality, material, durability.
- SIZE_FIT: size, fit, adjustable, wrist size.
- PRICE_BUY: price, how to order, where to buy, link please, available?
- TAG: only tags friends, nothing to answer (empty reply).
- ORDER_STATUS: where is my order, tracking, delivery of an order already placed.
- COMPLAINT: any problem, accusation or negative experience.
- OTHER: anything else.

"answerable" is true only when the reply answers the comment fully using the facts above and needs nothing a person must look up or decide. A compliment answered with a thank-you IS answerable, in any language. A general price or how-to-buy question IS answerable with the Shop Now / zyvor.fashion line. Questions about material or wear (silver, gold, steel grade, plating, tarnish, colour fading, rust, allergy), a specific colour or design, COD, payment, discounts, delivery time, stock or a specific order are NEVER answerable. For SPAM, suggestedReply is "". For NEGATIVE, draft a calm, sorry reply that points to support@zyvor.fashion (a person approves it).

Translations (staff read only English): "language" is the comment's language in English words ("English", "Hinglish", "Hindi", "Tamil"…; emoji-only is "English"). "messageEnglish" is a faithful English translation of the comment, or "" if the comment is already plain English. "reason" is always in English.

Respond with ONLY a JSON object, no markdown fences, no extra text:
{"classification":"GOOD|SPAM|NEGATIVE","intent":"COMPLIMENT|PRODUCT_QUESTION|SIZE_FIT|PRICE_BUY|TAG|ORDER_STATUS|COMPLAINT|OTHER","answerable":true|false,"reason":"<one short sentence>","suggestedReply":"<reply text, or empty string>","language":"<language>","messageEnglish":"<translation or empty>"}`;

function safeParse(raw: string): ClassifyResult | null {
  const cleaned = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    const parsed = JSON.parse(cleaned);
    const intent: Intent = (INTENTS as readonly string[]).includes(parsed.intent) ? parsed.intent : "OTHER";
    // The model sometimes puts an intent word in "classification" (seen:
    // "OTHER"). Keep the comment, but never let such a result auto-reply.
    let classification: Classification = parsed.classification;
    let answerable = parsed.answerable === true;
    if (classification !== "GOOD" && classification !== "SPAM" && classification !== "NEGATIVE") {
      if (!(INTENTS as readonly string[]).includes(parsed.intent)) return null;
      classification = intent === "COMPLAINT" ? "NEGATIVE" : "GOOD";
      answerable = false;
    }
    const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
    const suggestedReply = classification !== "SPAM" && intent !== "TAG" ? str(parsed.suggestedReply) : "";
    return {
      classification,
      intent,
      answerable,
      reason: str(parsed.reason),
      suggestedReply,
      language: str(parsed.language),
      messageEn: str(parsed.messageEnglish),
      suggestedReplyEn: "", // filled by classifyComment from a separate back-translation
    };
  } catch {
    return null;
  }
}

// Last check before an automatic public reply: the model was told not to
// state prices, numbers or links, so a reply that has any is left for a
// person instead of trusting the prompt.
const PRICE_RE = /(₹|\brs\.?\s*\d|\binr\b|\d+\s*(rs|rupees?|off|%))/i;
const URL_RE = /(https?:\/\/|www\.|\b[\w-]+\.(com|in|co|link|ly|me)\b)/i;
const ALLOWED_DIGITS_RE = /\b1[ -](years?|saal|साल)|\b3[ -]inch(es)?/gi;
export function autoReplySafetyIssue(reply: string): string | null {
  if (!reply.trim()) return "empty reply";
  if (reply.length > 300) return "reply longer than 300 characters";
  if (PRICE_RE.test(reply)) return "reply mentions a price or discount";
  if (PHONE_RE.test(reply)) return "reply contains a phone-like number";
  if (/@/.test(reply.replace(/support@zyvor\.fashion/gi, ""))) return "reply contains an email or mention";
  if (URL_RE.test(reply.replace(/\bzyvor\.fashion\b/gi, ""))) return "reply contains a link other than zyvor.fashion";
  if (/track\.zyvor\.fashion/i.test(reply)) return "reply contains the tracking link";
  if (/\d/.test(reply.replace(ALLOWED_DIGITS_RE, ""))) return "reply contains a number";
  return null;
}

// Topics the brand facts do not cover. The model still marks some of these
// "answerable" and fills the gap ("designed to resist fading"), so a comment
// that mentions one is never auto-replied, whatever the model said.
const NEEDS_PERSON_RE =
  /(silver|gold|chandi|चांदी|sona|सोना|steel grade|316|plat(ed|ing)|tarnish|fad(e|ing)|rust|kala pad|allerg|cod|cash on delivery|payment|pay kaise|discount|offer|coupon|deliver|kab tak|kab aayega|stock|colou?r|rang|original|real hai|fake|order|refund|return|exchange|replace)/i;
export function commentNeedsPerson(message: string): string | null {
  const m = message.match(NEEDS_PERSON_RE);
  return m ? `mentions "${m[0]}"` : null;
}

// classification === "" means "call failed, retry later" — sync.ts only
// (re)classifies rows still at "", so a transient LLM failure self-heals on
// the next sync pass instead of getting stuck misclassified.
export async function classifyComment(message: string, ctx: CommentContext): Promise<ClassifyResult> {
  const ruleHit = rulesClassify(message);
  if (ruleHit) return ruleHit;

  const user = [
    `Platform: ${ctx.platform}`,
    `Post: ${ctx.postTitle || "(no caption)"}`,
    ctx.parentMessage ? `This comment replies to: ${ctx.parentMessage.slice(0, 500)}` : "",
    `Comment:\n${message.slice(0, 2000)}`,
  ]
    .filter(Boolean)
    .join("\n");
  try {
    const raw = await callOpenAI(SYSTEM_PROMPT, user, { maxTokens: 600, temperature: 0 });
    const parsed = safeParse(raw);
    if (parsed && parsed.suggestedReply && parsed.language && parsed.language.toLowerCase() !== "english") {
      // A separate call translates the reply text itself, so a garbled or
      // wrong reply shows up in English instead of the model's own summary of
      // what it meant to say. On failure the UI offers its Translate button.
      parsed.suggestedReplyEn = await translateToEnglish(parsed.suggestedReply).then((t) => t.english, () => "");
    }
    if (parsed) return parsed;
    return { classification: "", intent: "", answerable: false, reason: "LLM response could not be parsed", suggestedReply: "", language: "", messageEn: "", suggestedReplyEn: "" };
  } catch (e) {
    return { classification: "", intent: "", answerable: false, reason: e instanceof Error ? e.message : "classification request failed", suggestedReply: "", language: "", messageEn: "", suggestedReplyEn: "" };
  }
}

const TRANSLATE_PROMPT = `Translate a social media comment (or a reply to one) for a staff member who reads only English. The text may be English, Hinglish (Hindi in Latin letters), Hindi, another Indian language, or any other language, and may contain emojis.
Respond with ONLY a JSON object: {"language":"<the text's language in English words, e.g. English, Hinglish, Tamil>","english":"<literal English translation, keeping emojis and tone; the text itself if it is already plain English>"}
Translate literally, word for word where needed. Never fix, smooth over or guess past mistakes: the staff member must see exactly what the text says, so wrong words, odd grammar or nonsense stay wrong in the English, and a part that makes no sense is followed by [unclear].`;

// On-demand translation for the Translate button and the "In English" box
// beside an edited draft. Throws on failure so the UI shows the error
// instead of an empty translation that looks like "nothing to translate".
export async function translateToEnglish(text: string): Promise<{ language: string; english: string }> {
  const raw = await callOpenAI(TRANSLATE_PROMPT, text.slice(0, 2000), { maxTokens: 600, temperature: 0 });
  const cleaned = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const parsed = JSON.parse(cleaned);
  if (typeof parsed?.english !== "string" || !parsed.english.trim()) throw new Error("translation came back empty");
  return { language: typeof parsed.language === "string" ? parsed.language.trim() : "", english: parsed.english.trim() };
}
