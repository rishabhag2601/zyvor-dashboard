import { callOpenAIJson } from "../aiClient";
import { getDb, mainDb } from "../db";
import type { StoreId } from "../stores";
import { trimQuoted } from "../supportEmail/draft";
import { INTENTS } from "./writer";

// The support agents learn from staff replies (owner, 2026-10-19: "learn
// from all edited mails so it can be automated after some time").
//   1. Every reply a person sends from the inbox becomes a SupportLesson:
//      the AI's draft (SupportEmailDraft.originalBody) next to what was sent.
//   2. learnFromReplies() (support-email cron) asks a model what the edit
//      teaches, as short general rules, and merges them into the style guide
//      (Setting "{brand}:support_style_guide"); owner-added rules stay, and
//      rules the owner removed are never learned again.
//   3. The Reply Writer gets the style guide plus the 3 most similar past
//      replies as examples (learningContext()).
//   4. readiness() measures, per intent, how often drafts go out unchanged;
//      the owner switches auto-send on per intent in Customer Support →
//      Agent Learning (Setting "{brand}:support_auto_intents").
// Policy and facts still win: the verifier checks every reply as before.

const LEARN_MODEL = process.env.SUPPORT_LEARN_MODEL || "gpt-4o";
const LEARN_PER_RUN = 10;
const MAX_RULES = 30;
export const READY_MIN_SAMPLES = 15;
export const READY_MIN_RATE = 0.85; // share of drafts sent unchanged or with minor edits

export const STYLE_GUIDE_KEY = (brand: StoreId) => `${brand}:support_style_guide`;
export const AUTO_INTENTS_KEY = (brand: StoreId) => `${brand}:support_auto_intents`;
// Auto-send before the owner chose per intent (pipeline.ts, 2026-10-18).
export const DEFAULT_AUTO_INTENTS = ["order_status", "return", "exchange", "refund", "damaged_or_defective", "wrong_item"];

export interface StyleRule { id: string; text: string; count: number; source: "learned" | "owner"; updatedAt: string }
export interface StyleGuide { rules: StyleRule[]; removed: string[]; updatedAt: string | null }

// ── similarity ─────────────────────────────────────────────────────────
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}₹#@.\s]/gu, " ").split(/\s+/).filter(Boolean);

// Share of words the two texts have in common, in order (2·LCS / total).
export function similarity(a: string, b: string): number {
  const x = words(a).slice(0, 600);
  const y = words(b).slice(0, 600);
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  let prev = new Array(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    const cur = new Array(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j++) cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return (2 * prev[y.length]) / (x.length + y.length);
}

export function changeLevel(sim: number): "none" | "minor" | "major" | "rewritten" {
  if (sim >= 0.97) return "none";
  if (sim >= 0.85) return "minor";
  if (sim >= 0.5) return "major";
  return "rewritten";
}

// ── settings ───────────────────────────────────────────────────────────
export async function getStyleGuide(brand: StoreId): Promise<StyleGuide> {
  const row = await mainDb.setting.findUnique({ where: { key: STYLE_GUIDE_KEY(brand) } });
  if (!row) return { rules: [], removed: [], updatedAt: null };
  const g = JSON.parse(row.value) as StyleGuide;
  if (!Array.isArray(g.rules)) throw new Error(`Setting ${STYLE_GUIDE_KEY(brand)} has no rules array`);
  return { rules: g.rules, removed: g.removed ?? [], updatedAt: g.updatedAt ?? null };
}

export async function saveStyleGuide(brand: StoreId, g: StyleGuide): Promise<void> {
  const value = JSON.stringify({ ...g, updatedAt: new Date().toISOString() });
  await mainDb.setting.upsert({ where: { key: STYLE_GUIDE_KEY(brand) }, update: { value }, create: { key: STYLE_GUIDE_KEY(brand), value } });
}

export async function getAutoIntents(brand: StoreId): Promise<string[]> {
  const row = await mainDb.setting.findUnique({ where: { key: AUTO_INTENTS_KEY(brand) } });
  if (!row) return DEFAULT_AUTO_INTENTS;
  const v = JSON.parse(row.value);
  if (!Array.isArray(v)) throw new Error(`Setting ${AUTO_INTENTS_KEY(brand)} is not a JSON array`);
  return v.filter((x): x is string => typeof x === "string");
}

export async function setAutoIntents(brand: StoreId, intents: string[]): Promise<void> {
  const value = JSON.stringify([...new Set(intents.filter((i) => (INTENTS as string[]).includes(i)))]);
  await mainDb.setting.upsert({ where: { key: AUTO_INTENTS_KEY(brand) }, update: { value }, create: { key: AUTO_INTENTS_KEY(brand), value } });
}

const newId = () => Math.random().toString(36).slice(2, 10);

// ── 1. record ──────────────────────────────────────────────────────────
// Called by sendDraft() after a person's reply went out. Never for "auto".
export async function recordSentReply(brand: StoreId, draftId: number, sentBy: string): Promise<void> {
  const db = getDb(brand);
  const d = await db.supportEmailDraft.findUnique({ where: { id: draftId } });
  if (!d || d.status !== "sent") return;
  const m = await db.supportEmail.findUnique({ where: { id: d.emailId }, select: { textBody: true, subject: true } });
  const kase = await db.supportCase.findFirst({ where: { brand, draftId }, select: { intent: true } });
  const kind = d.createdBy !== "ai" ? "manual" : d.originalBody ? "edited" : "approved";
  const sim = kind === "edited" ? similarity(d.originalBody, d.body) : 0;
  await db.supportLesson.upsert({
    where: { brand_draftId: { brand, draftId } },
    update: {},
    create: {
      brand,
      draftId,
      emailId: d.emailId,
      intent: kase?.intent ?? "",
      kind,
      customerText: `${m?.subject ?? ""}\n${trimQuoted(m?.textBody ?? "")}`.slice(0, 4000),
      aiDraft: d.originalBody,
      finalReply: d.body,
      similarity: sim,
      changeLevel: kind === "edited" ? changeLevel(sim) : "",
      sentBy,
      // Rules come only from a real difference (an edited AI draft) or a
      // reply the team wrote itself. Unchanged drafts teach nothing new, and
      // without the AI's original text the model only learns the AI's own
      // style back (tried 2026-10-19: "Use a warm closing"). Both still count:
      // as readiness samples or as examples for similar mails.
      status: kind === "approved" || (kind === "edited" && changeLevel(sim) === "none") ? "learned" : "pending",
    },
  });
}

// Replies staff sent before learning existed (or whose recording failed).
async function backfill(brand: StoreId): Promise<number> {
  const db = getDb(brand);
  const have = await db.supportLesson.findMany({ where: { brand }, select: { draftId: true } });
  const sent = await db.supportEmailDraft.findMany({
    where: { brand, status: "sent", approvedBy: { startsWith: "user:" }, id: { notIn: have.map((h) => h.draftId) } },
    select: { id: true, approvedBy: true },
  });
  for (const d of sent) await recordSentReply(brand, d.id, d.approvedBy);
  return sent.length;
}

// ── 2. learn ───────────────────────────────────────────────────────────
const EXTRACT_SYSTEM = `You coach the AI that drafts customer-support emails for Zyvor, an Indian men's jewellery brand. You get a customer's mail, the AI's draft (if any) and the reply the support team actually sent. Work out what the team's version teaches the AI for FUTURE mails.
Return ONLY a json object:
{"intent":"${INTENTS.join("|")}","lessons":["..."],"summary":"<one line: what the team changed>"}
- lessons: 0-4 short imperative rules in English that generalise to other customers, e.g. "Keep replies under 5 sentences", "Do not apologise twice", "For size issues, offer an exchange before a return", "Sign off with the customer's first name in the greeting". No order numbers, names, amounts or dates of this case. Skip pure typo fixes and anything specific to this one customer. If the team only reworded without a real pattern, return an empty list.
- Learn ONLY from what the team did differently from the AI: added or removed facts, steps, offers or wording habits, a different decision, length, greeting or sign-off. Never generic customer-service advice ("be polite", "offer further help", "use a warm closing") unless the team added exactly that.
- Without an AI draft (the team wrote the reply), learn only concrete habits of the team's reply: how they open, what they always state, how long it is.`;

const MERGE_SYSTEM = `You maintain the style guide the support-reply AI follows. You get the current rules (with how many edits taught each) and new lessons. Merge them:
- A new lesson that says the same as an existing rule: keep the existing wording (or a clearer one) and add to its count.
- A new lesson that contradicts a LEARNED rule: the newer lesson wins, replace the rule.
- Never change or drop OWNER rules; never re-add a rule from the REMOVED list or one that means the same.
- At most ${MAX_RULES} rules in total; drop the learned rules with the lowest count first.
Return ONLY a json object: {"rules":[{"id":"<existing id, or empty for a new rule>","text":"...","count":n}]} including the owner rules unchanged.`;

async function mergeIntoGuide(brand: StoreId, lessons: string[]): Promise<void> {
  if (!lessons.length) return;
  const g = await getStyleGuide(brand);
  const r = await callOpenAIJson(MERGE_SYSTEM, JSON.stringify({
    current: g.rules.map((x) => ({ id: x.id, text: x.text, count: x.count, source: x.source.toUpperCase() })),
    removed: g.removed,
    newLessons: lessons,
  }), { model: LEARN_MODEL, maxTokens: 2000 });
  if (!Array.isArray(r.rules)) throw new Error("style guide merge returned no rules array");
  const now = new Date().toISOString();
  const byId = new Map(g.rules.map((x) => [x.id, x]));
  const merged: StyleRule[] = [];
  for (const raw of r.rules as { id?: string; text?: string; count?: number }[]) {
    if (!raw || typeof raw.text !== "string" || !raw.text.trim()) continue;
    const old = raw.id ? byId.get(raw.id) : undefined;
    if (old?.source === "owner") { merged.push(old); continue; }
    merged.push({ id: old?.id ?? newId(), text: raw.text.trim().slice(0, 300), count: Math.max(1, Math.round(Number(raw.count) || 1)), source: "learned", updatedAt: old && old.text === raw.text.trim() ? old.updatedAt : now });
  }
  // Owner rules are never lost, whatever the model returned.
  for (const o of g.rules) if (o.source === "owner" && !merged.some((x) => x.id === o.id)) merged.push(o);
  await saveStyleGuide(brand, { rules: merged.slice(0, MAX_RULES + g.rules.filter((x) => x.source === "owner").length), removed: g.removed, updatedAt: now });
}

export async function learnFromReplies(brand: StoreId): Promise<{ backfilled: number; learned: number; failed: number; rulesFrom: number }> {
  const db = getDb(brand);
  const backfilled = await backfill(brand);
  const pending = await db.supportLesson.findMany({ where: { brand, status: "pending" }, orderBy: { createdAt: "asc" }, take: LEARN_PER_RUN });
  let learned = 0;
  let failed = 0;
  const lessons: string[] = [];
  const done: number[] = [];
  for (const l of pending) {
    try {
      const r = await callOpenAIJson(EXTRACT_SYSTEM, [
        `CUSTOMER MAIL:\n${l.customerText}`,
        l.aiDraft ? `\nAI DRAFT:\n${l.aiDraft}` : "\n(No AI draft: the team wrote this reply themselves, or the AI's original text was not kept.)",
        `\nREPLY THE TEAM SENT:\n${l.finalReply}`,
      ].join("\n"), { model: LEARN_MODEL, maxTokens: 500 });
      const got = Array.isArray(r.lessons) ? (r.lessons as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 3).map((x) => x.trim()).slice(0, 4) : [];
      const intent = !l.intent && (INTENTS as string[]).includes(String(r.intent)) ? String(r.intent) : l.intent;
      await db.supportLesson.update({ where: { id: l.id }, data: { lessonsJson: JSON.stringify(got), intent, error: "" } });
      lessons.push(...got);
      done.push(l.id);
      learned++;
    } catch (err) {
      failed++;
      await db.supportLesson.update({ where: { id: l.id }, data: { status: "failed", error: err instanceof Error ? err.message : String(err) } });
    }
  }
  if (lessons.length) {
    try {
      await mergeIntoGuide(brand, lessons);
    } catch (err) {
      // Lessons stay pending, so the next run merges them again.
      for (const id of done) await db.supportLesson.update({ where: { id }, data: { error: `style guide merge failed: ${err instanceof Error ? err.message : String(err)}` } });
      throw err;
    }
  }
  if (done.length) await db.supportLesson.updateMany({ where: { id: { in: done } }, data: { status: "learned" } });
  return { backfilled, learned, failed, rulesFrom: lessons.length };
}

// ── 3. use ─────────────────────────────────────────────────────────────
export async function learningContext(brand: StoreId, mailText: string): Promise<string> {
  const db = getDb(brand);
  const [guide, rows] = await Promise.all([
    getStyleGuide(brand),
    db.supportLesson.findMany({ where: { brand, kind: { in: ["edited", "manual", "approved"] } }, orderBy: { createdAt: "desc" }, take: 300, select: { customerText: true, finalReply: true, changeLevel: true, intent: true } }),
  ]);
  const want = new Set(words(mailText).filter((w) => w.length > 3));
  const scored = rows
    .map((r) => {
      const have = new Set(words(r.customerText).filter((w) => w.length > 3));
      let common = 0;
      for (const w of want) if (have.has(w)) common++;
      return { r, score: common / Math.max(1, Math.min(want.size, have.size)) };
    })
    .filter((x) => x.score > 0.15)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const parts: string[] = [];
  if (guide.rules.length) parts.push(`STYLE GUIDE (learned from the team's edits; follow it unless it conflicts with the policy or the facts):\n${guide.rules.map((x) => `- ${x.text}`).join("\n")}`);
  if (scored.length) parts.push(`REPLIES THE TEAM SENT TO SIMILAR MAILS (match their tone and structure; take facts ONLY from this mail's order facts, never from these):\n${scored.map((x, i) => `--- Example ${i + 1}${x.r.intent ? ` (${x.r.intent})` : ""}\nCustomer: ${x.r.customerText.slice(0, 600)}\nTeam's reply: ${x.r.finalReply.slice(0, 1200)}`).join("\n")}`);
  return parts.join("\n\n");
}

// ── 4. measure ─────────────────────────────────────────────────────────
export interface IntentReadiness { intent: string; reviewed: number; unchanged: number; minor: number; major: number; rate: number; ready: boolean; auto: boolean }

export async function readiness(brand: StoreId): Promise<IntentReadiness[]> {
  const db = getDb(brand);
  const [rows, auto] = await Promise.all([
    db.supportLesson.findMany({ where: { brand, kind: "edited" }, orderBy: { createdAt: "desc" }, take: 1000, select: { intent: true, changeLevel: true } }),
    getAutoIntents(brand),
  ]);
  return INTENTS.map((intent) => {
    // The latest 30 reviewed drafts of this kind: recent behaviour counts.
    const mine = rows.filter((r) => r.intent === intent).slice(0, 30);
    const unchanged = mine.filter((r) => r.changeLevel === "none").length;
    const minor = mine.filter((r) => r.changeLevel === "minor").length;
    const rate = mine.length ? (unchanged + minor) / mine.length : 0;
    return { intent, reviewed: mine.length, unchanged, minor, major: mine.length - unchanged - minor, rate, ready: mine.length >= READY_MIN_SAMPLES && rate >= READY_MIN_RATE, auto: auto.includes(intent) };
  });
}
