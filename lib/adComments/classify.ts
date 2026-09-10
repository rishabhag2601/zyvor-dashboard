// Two-layer comment classifier: cheap deterministic rules catch obvious spam
// without spending an LLM call (same "rules layer first" pattern as the NDR
// agent's REFUSAL_PHRASES); everything else goes to gpt-4o-mini (already
// funded/used for the AI ticket-draft agent — see lib/aiClient.ts) for the
// GOOD / SPAM / NEGATIVE call plus a suggested reply for GOOD comments.
import { callOpenAI } from "../aiClient";

export type Classification = "GOOD" | "SPAM" | "NEGATIVE";

export interface ClassifyResult {
  classification: Classification | ""; // "" only on a failure the caller should retry later
  reason: string;
  suggestedReply: string; // only meaningful when classification === "GOOD"
}

// Deterministic spam signals — links, phone numbers, and boilerplate
// promo/scam phrasing. Checked before the LLM call; a hit here skips the LLM
// entirely (cheaper, and these are unambiguous enough not to need judgment).
const LINK_RE = /(https?:\/\/|www\.)\S+/i;
const PHONE_RE = /(?:\+?\d[\d\-\s]{8,14}\d)/;
const SPAM_PHRASE_RE =
  /\b(dm me|check (my|our) (page|profile|bio|store)|follow (me|for follow|back)|work from home|make money (fast|online)|forex|crypto\s*(trading|invest)|casino|betting|earn\s*\$?\d|whatsapp me|call now for|congratulations you.?ve won|click (the )?link)\b/i;
const REPEATED_CHAR_RE = /(.)\1{6,}/; // e.g. "aaaaaaaa" / "!!!!!!!!"

export function rulesClassify(text: string): ClassifyResult | null {
  const t = (text || "").trim();
  if (!t) return { classification: "SPAM", reason: "empty/blank comment", suggestedReply: "" };
  if (LINK_RE.test(t)) return { classification: "SPAM", reason: "contains an external link", suggestedReply: "" };
  if (PHONE_RE.test(t)) return { classification: "SPAM", reason: "contains a phone number", suggestedReply: "" };
  if (SPAM_PHRASE_RE.test(t)) return { classification: "SPAM", reason: "matches known spam/promo phrasing", suggestedReply: "" };
  if (REPEATED_CHAR_RE.test(t)) return { classification: "SPAM", reason: "repeated-character spam pattern", suggestedReply: "" };
  return null;
}

const SYSTEM_PROMPT = `You moderate Instagram/Facebook ad comments for Zyvor, a men's fashion accessories brand (stainless steel bracelets, jewelry). Classify each comment and, only for GOOD comments, draft a reply in Zyvor's voice: friendly, concise, warm but not overly formal, no excessive emoji.

Comments may be in English, Hindi, Hinglish, or a regional Indian language — read them in whatever language they're in. Match the suggestedReply's language/tone to the comment's (Hinglish comment -> Hinglish-friendly reply is fine).

Classifications:
- GOOD: genuine interest, compliment, product question, purchase intent.
- SPAM: promo/scam, unrelated links, follow-for-follow, irrelevant bulk-looking text, giveaway bait.
- NEGATIVE: complaint, insult, abuse, attack on the brand/product/ad — do NOT draft a reply for these, a human handles them.

Respond with ONLY a JSON object, no markdown fences, no extra text:
{"classification":"GOOD|SPAM|NEGATIVE","reason":"<one short sentence>","suggestedReply":"<reply text, or empty string if not GOOD>"}`;

function safeParse(raw: string): ClassifyResult | null {
  const cleaned = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  try {
    const parsed = JSON.parse(cleaned);
    const classification = parsed.classification;
    if (classification !== "GOOD" && classification !== "SPAM" && classification !== "NEGATIVE") return null;
    return {
      classification,
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
      suggestedReply: classification === "GOOD" && typeof parsed.suggestedReply === "string" ? parsed.suggestedReply : "",
    };
  } catch {
    return null;
  }
}

// classification === "" means "call failed, retry later" — sync.ts only
// (re)classifies rows still at "", so a transient LLM failure self-heals on
// the next sync pass instead of getting stuck misclassified.
export async function classifyComment(message: string): Promise<ClassifyResult> {
  const ruleHit = rulesClassify(message);
  if (ruleHit) return ruleHit;

  try {
    const raw = await callOpenAI(SYSTEM_PROMPT, `Comment:\n${message}`, { maxTokens: 300 });
    const parsed = safeParse(raw);
    if (parsed) return parsed;
    return { classification: "", reason: "LLM response could not be parsed", suggestedReply: "" };
  } catch (e) {
    return { classification: "", reason: e instanceof Error ? e.message : "classification request failed", suggestedReply: "" };
  }
}
