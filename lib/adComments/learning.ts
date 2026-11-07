import { callOpenAIJson } from "../aiClient";
import { getDb, mainDb } from "../db";
import type { StoreId } from "../stores";
import { changeLevel, similarity, type StyleGuide, type StyleRule } from "../supportAgents/learning";

// The social agent learns from the replies a person sends on comments (owner,
// 2026-11-07: "it will learn from my manual reply ... when it learns well, we
// will move to 100% automation"). Same loop as the email agents
// (lib/supportAgents/learning.ts), with its own style guide and switches:
//   1. Every reply sent by a person (Approve & Send, or typed on Meta) is a
//      SocialLesson: the agent's draft next to what went out.
//   2. learnFromSocialReplies() (after each comments sync) turns real edits
//      into short rules in Setting "{brand}:social_style_guide".
//   3. The agent drafts with that guide plus the 3 most similar past replies.
//   4. socialReadiness() shows, per reply type, how often drafts went out
//      unchanged; the owner switches auto-reply on per type
//      (Setting "{brand}:social_auto_intents"). Nothing is auto by default.

const LEARN_MODEL = process.env.SUPPORT_LEARN_MODEL || "gpt-4o";
const LEARN_PER_RUN = 10;
const MAX_RULES = 25;
export const SOCIAL_READY_MIN_SAMPLES = 15;
export const SOCIAL_READY_MIN_RATE = 0.85;

// Reply types that may ever be switched to auto. Complaints, tags and
// "other" always need a person.
export const SOCIAL_AUTO_ELIGIBLE = ["COMPLIMENT", "PRODUCT_QUESTION", "SIZE_FIT", "PRICE_BUY", "ORDER_STATUS"] as const;

export type SocialChannel = "comment" | "dm";
// Comments and Instagram DMs learn separately: a private chat reads
// differently from a public comment reply.
const GUIDE_KEY = (brand: StoreId, ch: SocialChannel) => (ch === "dm" ? `${brand}:social_dm_style_guide` : `${brand}:social_style_guide`);
const AUTO_KEY = (brand: StoreId, ch: SocialChannel) => (ch === "dm" ? `${brand}:social_dm_auto_intents` : `${brand}:social_auto_intents`);

export async function getSocialStyleGuide(brand: StoreId, ch: SocialChannel = "comment"): Promise<StyleGuide> {
  const row = await mainDb.setting.findUnique({ where: { key: GUIDE_KEY(brand, ch) } });
  if (!row) return { rules: [], removed: [], updatedAt: null };
  const g = JSON.parse(row.value) as StyleGuide;
  if (!Array.isArray(g.rules)) throw new Error(`Setting ${GUIDE_KEY(brand, ch)} has no rules array`);
  return { rules: g.rules, removed: g.removed ?? [], updatedAt: g.updatedAt ?? null };
}

export async function saveSocialStyleGuide(brand: StoreId, g: StyleGuide, ch: SocialChannel = "comment"): Promise<void> {
  const value = JSON.stringify({ ...g, updatedAt: new Date().toISOString() });
  await mainDb.setting.upsert({ where: { key: GUIDE_KEY(brand, ch) }, update: { value }, create: { key: GUIDE_KEY(brand, ch), value } });
}

export async function getSocialAutoIntents(brand: StoreId, ch: SocialChannel = "comment"): Promise<string[]> {
  const row = await mainDb.setting.findUnique({ where: { key: AUTO_KEY(brand, ch) } });
  if (!row) return [];
  const v = JSON.parse(row.value);
  if (!Array.isArray(v)) throw new Error(`Setting ${AUTO_KEY(brand, ch)} is not a JSON array`);
  return v.filter((x): x is string => typeof x === "string" && (SOCIAL_AUTO_ELIGIBLE as readonly string[]).includes(x));
}

export async function setSocialAutoIntents(brand: StoreId, intents: string[], ch: SocialChannel = "comment"): Promise<string[]> {
  const clean = [...new Set(intents.filter((x) => (SOCIAL_AUTO_ELIGIBLE as readonly string[]).includes(x)))];
  const value = JSON.stringify(clean);
  await mainDb.setting.upsert({ where: { key: AUTO_KEY(brand, ch) }, update: { value }, create: { key: AUTO_KEY(brand, ch), value } });
  return clean;
}

// ── 1. record ──────────────────────────────────────────────────────────
export async function recordSocialReply(
  brand: StoreId,
  r: { channel: SocialChannel; refId: string; intent: string; language: string; customerText: string; aiDraft: string; finalReply: string; sentBy: string }
): Promise<void> {
  const db = getDb(brand);
  const kind = r.aiDraft.trim() ? "edited" : "manual";
  const sim = kind === "edited" ? similarity(r.aiDraft, r.finalReply) : 0;
  const level = kind === "edited" ? changeLevel(sim) : "";
  await db.socialLesson.upsert({
    where: { brand_channel_refId: { brand, channel: r.channel, refId: r.refId } },
    update: {},
    create: {
      brand,
      channel: r.channel,
      refId: r.refId,
      intent: r.intent,
      language: r.language,
      kind,
      customerText: r.customerText.slice(0, 2000),
      aiDraft: r.aiDraft,
      finalReply: r.finalReply,
      similarity: sim,
      changeLevel: level,
      sentBy: r.sentBy,
      // A draft sent unchanged teaches no rule; it still counts for readiness
      // and as an example.
      status: level === "none" ? "learned" : "pending",
    },
  });
}

// ── 2. learn ───────────────────────────────────────────────────────────
const EXTRACT_SYSTEM = (ch: SocialChannel) => `You coach the AI that drafts ${ch === "dm" ? "private Instagram direct-message replies" : "public replies to Instagram and Facebook comments"} for Zyvor, an Indian men's jewellery brand. You get a customer's ${ch === "dm" ? "messages" : "comment"}, the AI's draft (if any) and the reply the team actually sent. Work out what the team's version teaches the AI for FUTURE comments.
Return ONLY a json object: {"lessons":["..."]}
- 0-3 short imperative rules in English that generalise to other customers, e.g. "Keep replies to one sentence", "Use 'bhai' for Hinglish comments", "Add a heart emoji to compliments", "For price questions, lead with the prepaid offer". No names, prices or order numbers of this case.
- Learn ONLY from what the team did differently from the AI (tone, length, emojis, wording habits, what they add or leave out). Skip typo fixes and anything specific to this one comment. If there is no real pattern, return an empty list.
- Without an AI draft, learn only concrete habits of the team's reply.`;

const MERGE_SYSTEM = `You maintain the style guide a social-media reply AI follows. You get the current rules (with how many edits taught each) and new lessons. Merge them:
- A new lesson that says the same as an existing rule: keep the clearer wording and add to its count.
- A new lesson that contradicts a LEARNED rule: the newer lesson wins.
- Never change or drop OWNER rules; never re-add a rule from the REMOVED list or one that means the same.
- At most ${MAX_RULES} rules; drop the learned rules with the lowest count first.
Return ONLY a json object: {"rules":[{"id":"<existing id, or empty for a new rule>","text":"...","count":n}]} including the owner rules unchanged.`;

const newId = () => Math.random().toString(36).slice(2, 10);

async function mergeIntoGuide(brand: StoreId, lessons: string[], ch: SocialChannel): Promise<void> {
  const g = await getSocialStyleGuide(brand, ch);
  const r = await callOpenAIJson(MERGE_SYSTEM, JSON.stringify({
    current: g.rules.map((x) => ({ id: x.id, text: x.text, count: x.count, source: x.source.toUpperCase() })),
    removed: g.removed,
    newLessons: lessons,
  }), { model: LEARN_MODEL, maxTokens: 1500 });
  if (!Array.isArray(r.rules)) throw new Error("social style guide merge returned no rules array");
  const now = new Date().toISOString();
  const byId = new Map(g.rules.map((x) => [x.id, x]));
  const merged: StyleRule[] = [];
  for (const raw of r.rules as { id?: string; text?: string; count?: number }[]) {
    if (!raw || typeof raw.text !== "string" || !raw.text.trim()) continue;
    const old = raw.id ? byId.get(raw.id) : undefined;
    if (old?.source === "owner") { merged.push(old); continue; }
    merged.push({ id: old?.id ?? newId(), text: raw.text.trim().slice(0, 300), count: Math.max(1, Math.round(Number(raw.count) || 1)), source: "learned", updatedAt: old && old.text === raw.text.trim() ? old.updatedAt : now });
  }
  for (const o of g.rules) if (o.source === "owner" && !merged.some((x) => x.id === o.id)) merged.push(o);
  await saveSocialStyleGuide(brand, { rules: merged.slice(0, MAX_RULES + g.rules.filter((x) => x.source === "owner").length), removed: g.removed, updatedAt: now }, ch);
}

export async function learnFromSocialReplies(brand: StoreId, ch: SocialChannel = "comment"): Promise<{ learned: number; failed: number; rules: number }> {
  const db = getDb(brand);
  const pending = await db.socialLesson.findMany({ where: { brand, channel: ch, status: "pending" }, orderBy: { createdAt: "asc" }, take: LEARN_PER_RUN });
  let learned = 0;
  let failed = 0;
  const lessons: string[] = [];
  const done: number[] = [];
  for (const l of pending) {
    try {
      const r = await callOpenAIJson(EXTRACT_SYSTEM(ch), [
        `${ch === "dm" ? "CUSTOMER MESSAGES" : "COMMENT"}:\n${l.customerText}`,
        l.aiDraft ? `\nAI DRAFT:\n${l.aiDraft}` : "\n(No AI draft: the team wrote this reply themselves.)",
        `\nREPLY THE TEAM SENT:\n${l.finalReply}`,
      ].join("\n"), { model: LEARN_MODEL, maxTokens: 300 });
      const got = Array.isArray(r.lessons) ? (r.lessons as unknown[]).filter((x): x is string => typeof x === "string" && x.trim().length > 3).map((x) => x.trim()).slice(0, 3) : [];
      await db.socialLesson.update({ where: { id: l.id }, data: { lessonsJson: JSON.stringify(got), error: "" } });
      lessons.push(...got);
      done.push(l.id);
      learned++;
    } catch (err) {
      failed++;
      await db.socialLesson.update({ where: { id: l.id }, data: { status: "failed", error: err instanceof Error ? err.message : String(err) } });
    }
  }
  if (lessons.length) {
    try {
      await mergeIntoGuide(brand, lessons, ch);
    } catch (err) {
      // Lessons stay pending, so the next run merges them again.
      for (const id of done) await db.socialLesson.update({ where: { id }, data: { error: `style guide merge failed: ${err instanceof Error ? err.message : String(err)}` } });
      throw err;
    }
  }
  if (done.length) await db.socialLesson.updateMany({ where: { id: { in: done } }, data: { status: "learned" } });
  return { learned, failed, rules: lessons.length };
}

// ── 3. use ─────────────────────────────────────────────────────────────
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

export async function socialLearningContext(brand: StoreId, text: string, channel: SocialChannel = "comment"): Promise<string> {
  const db = getDb(brand);
  const [guide, rows] = await Promise.all([
    getSocialStyleGuide(brand, channel),
    db.socialLesson.findMany({ where: { brand, channel }, orderBy: { createdAt: "desc" }, take: 300, select: { customerText: true, finalReply: true, intent: true } }),
  ]);
  const want = new Set(words(text).filter((w) => w.length > 2));
  const scored = rows
    .map((r) => {
      const have = new Set(words(r.customerText).filter((w) => w.length > 2));
      let common = 0;
      for (const w of want) if (have.has(w)) common++;
      return { r, score: common / Math.max(1, Math.min(want.size, have.size)) };
    })
    .filter((x) => x.score > 0.2)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);
  const parts: string[] = [];
  if (guide.rules.length) parts.push(`STYLE GUIDE (learned from the team's own replies; follow it unless it breaks a rule or fact above):\n${guide.rules.map((x) => `- ${x.text}`).join("\n")}`);
  if (scored.length) parts.push(`REPLIES THE TEAM POSTED TO SIMILAR COMMENTS (match their tone; take prices and facts ONLY from the facts above, never from these):\n${scored.map((x, i) => `--- Example ${i + 1}${x.r.intent ? ` (${x.r.intent})` : ""}\nComment: ${x.r.customerText.slice(0, 300)}\nTeam's reply: ${x.r.finalReply.slice(0, 400)}`).join("\n")}`);
  return parts.join("\n\n");
}

// ── 4. measure ─────────────────────────────────────────────────────────
export interface SocialReadiness { intent: string; reviewed: number; unchanged: number; minor: number; major: number; rate: number; ready: boolean; auto: boolean }

export async function socialReadiness(brand: StoreId, channel: SocialChannel = "comment"): Promise<SocialReadiness[]> {
  const db = getDb(brand);
  const [rows, auto] = await Promise.all([
    db.socialLesson.findMany({ where: { brand, channel, kind: "edited" }, orderBy: { createdAt: "desc" }, take: 1000, select: { intent: true, changeLevel: true } }),
    getSocialAutoIntents(brand, channel),
  ]);
  return SOCIAL_AUTO_ELIGIBLE.map((intent) => {
    const mine = rows.filter((r) => r.intent === intent).slice(0, 30);
    const unchanged = mine.filter((r) => r.changeLevel === "none").length;
    const minor = mine.filter((r) => r.changeLevel === "minor").length;
    const rate = mine.length ? (unchanged + minor) / mine.length : 0;
    return { intent, reviewed: mine.length, unchanged, minor, major: mine.length - unchanged - minor, rate, ready: mine.length >= SOCIAL_READY_MIN_SAMPLES && rate >= SOCIAL_READY_MIN_RATE, auto: auto.includes(intent) };
  });
}
