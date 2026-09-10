#!/usr/bin/env node
// Standalone cron for Zyvor ad-comment moderation — same pattern as
// scripts/meta-sync-zyvor.mjs / inventory-alert-zyvor.mjs: @libsql/client
// directly (no Prisma/TS import), .env.local loaded explicitly since cron's
// environment doesn't inherit the Next.js process's env.
//
// Cheap-first: probes the two required Meta scopes (pages_read_user_content,
// pages_manage_engagement) via one debug_token call before doing anything
// else. While pending, it logs and exits — no point burning Graph quota on a
// call that will just come back #10 every 15 minutes. Once granted, it does
// the real thing: pulls active-ad posts (incl. dark posts), reads comments,
// upserts, classifies new rows (rules first, then gpt-4o-mini), and honors
// the AutoReplyGood/AutoHideSpam toggles (hide-only auto path, never delete).
//
// Usage: node scripts/ad-comments-sync-zyvor.mjs

import { createClient } from "@libsql/client";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import dotenv from "dotenv";

const __dir = dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: join(__dir, "../.env.local"), quiet: true });

const BRAND = "zyvor";
const GRAPH = "https://graph.facebook.com/v21.0";
const PAGE_ID = "1125231400678309";

const MAIN_DB_PATH = process.env.DATABASE_PATH ?? join(__dir, "../prisma/dev.db");
const ZYVOR_DB_PATH = process.env.ZYVOR_DATABASE_PATH ?? join(__dir, "../prisma/zyvor.db");
const mainDb = createClient({ url: `file:${MAIN_DB_PATH}` });
const db = createClient({ url: `file:${ZYVOR_DB_PATH}` });

const SQLITE_BUSY_TIMEOUT_MS = 5000;
async function applyPragmas() {
  try {
    await db.execute("PRAGMA journal_mode=WAL;");
    await db.execute(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (err) {
    console.error("[ad-comments-sync-zyvor] failed to apply PRAGMAs:", err instanceof Error ? err.message : err);
  }
}
await applyPragmas();

async function getSetting(key) {
  const res = await mainDb.execute({ sql: "SELECT value FROM Setting WHERE key = ?", args: [key] });
  return res.rows[0]?.value ?? null;
}

const ADS_TOKEN = process.env.ZYVOR_ADS_TOKEN || (await getSetting("zyvor:meta_access_token"));
const ACCOUNT = process.env.ZYVOR_META_AD_ACCOUNT_ID || (await getSetting("zyvor:meta_ad_account_id"));

if (!ADS_TOKEN || !ACCOUNT) {
  console.error(`[ad-comments-sync-zyvor] missing token or ad account (token=${!!ADS_TOKEN} account=${!!ACCOUNT}) — skipping run`);
  process.exit(0);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function mintPageToken() {
  const res = await fetch(`${GRAPH}/me/accounts?access_token=${encodeURIComponent(ADS_TOKEN)}`);
  const data = await res.json();
  if (data?.error) throw new Error(data.error.message || `HTTP ${res.status}`);
  const page = (data.data ?? []).find((p) => p.id === PAGE_ID);
  if (!page?.access_token) throw new Error(`page ${PAGE_ID} not found in /me/accounts`);
  return page.access_token;
}

async function probeScopes(pageToken) {
  const res = await fetch(`${GRAPH}/debug_token?` + new URLSearchParams({ input_token: pageToken, access_token: ADS_TOKEN }));
  const data = await res.json();
  if (data?.error) return { ok: false, read: false, manage: false, error: data.error.message };
  const scopes = data?.data?.scopes ?? [];
  return { ok: true, read: scopes.includes("pages_read_user_content"), manage: scopes.includes("pages_manage_engagement") };
}

function classifyGraphError(data, fallbackStatus) {
  const err = data?.error;
  const message = err?.message || `HTTP ${fallbackStatus}`;
  if (err?.code === 10) return { ok: false, reason: "permission_pending", error: message };
  if (err?.code === 190) return { ok: false, reason: "token_error", error: message };
  return { ok: false, reason: "other", error: message };
}

async function fetchActiveAdPosts() {
  const byPost = new Map();
  let url =
    `${GRAPH}/act_${ACCOUNT}/ads?` +
    new URLSearchParams({
      fields: "id,name,effective_status,creative{id,effective_object_story_id}",
      // "filtering" is the Marketing API's param name for this — not "filter"
      // (that's the unrelated stream/toplevel param on the comments edge below).
      filtering: JSON.stringify([{ field: "effective_status", operator: "IN", value: ["ACTIVE"] }]),
      limit: "100",
      access_token: ADS_TOKEN,
    });
  let pages = 0;
  while (url && pages < 20) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) throw new Error(data.error.message || `HTTP ${res.status}`);
    for (const ad of data.data ?? []) {
      const postId = ad.creative?.effective_object_story_id;
      if (!postId) continue;
      const existing = byPost.get(postId);
      if (existing) existing.ads.push({ id: ad.id, name: ad.name });
      else byPost.set(postId, { postId, ads: [{ id: ad.id, name: ad.name }] });
    }
    url = data.paging?.next ?? "";
    pages++;
    if (url) await sleep(150);
  }
  return [...byPost.values()];
}

async function fetchComments(postId, pageToken) {
  const comments = [];
  let url =
    `${GRAPH}/${encodeURIComponent(postId)}/comments?` +
    new URLSearchParams({
      fields: "id,message,from,created_time,like_count,comment_count,is_hidden,parent",
      filter: "stream",
      order: "reverse_chronological",
      limit: "100",
      access_token: pageToken,
    });
  let pages = 0;
  while (url && pages < 20) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) return classifyGraphError(data, res.status);
    for (const c of data.data ?? []) {
      comments.push({
        id: c.id,
        message: c.message ?? "",
        fromId: c.from?.id ?? "",
        fromName: c.from?.name ?? "(unknown)",
        createdTime: c.created_time,
        likeCount: c.like_count ?? 0,
        commentCount: c.comment_count ?? 0,
        isHidden: !!c.is_hidden,
        parentId: c.parent?.id ?? "",
      });
    }
    url = data.paging?.next ?? "";
    pages++;
    if (url) await sleep(150);
  }
  return { ok: true, comments };
}

// ── Classification: rules first, then gpt-4o-mini (same rules as lib/adComments/classify.ts) ──
const LINK_RE = /(https?:\/\/|www\.)\S+/i;
const PHONE_RE = /(?:\+?\d[\d\-\s]{8,14}\d)/;
const SPAM_PHRASE_RE = /\b(dm me|check (my|our) (page|profile|bio|store)|follow (me|for follow|back)|work from home|make money (fast|online)|forex|crypto\s*(trading|invest)|casino|betting|earn\s*\$?\d|whatsapp me|call now for|congratulations you.?ve won|click (the )?link)\b/i;
const REPEATED_CHAR_RE = /(.)\1{6,}/;

function rulesClassify(text) {
  const t = (text || "").trim();
  if (!t) return { classification: "SPAM", reason: "empty/blank comment", suggestedReply: "" };
  if (LINK_RE.test(t)) return { classification: "SPAM", reason: "contains an external link", suggestedReply: "" };
  if (PHONE_RE.test(t)) return { classification: "SPAM", reason: "contains a phone number", suggestedReply: "" };
  if (SPAM_PHRASE_RE.test(t)) return { classification: "SPAM", reason: "matches known spam/promo phrasing", suggestedReply: "" };
  if (REPEATED_CHAR_RE.test(t)) return { classification: "SPAM", reason: "repeated-character spam pattern", suggestedReply: "" };
  return null;
}

const SYSTEM_PROMPT = `You moderate Instagram/Facebook ad comments for Zyvor, a men's fashion accessories brand (stainless steel bracelets, jewelry). Classify each comment and, only for GOOD comments, draft a reply in Zyvor's voice: friendly, concise, warm but not overly formal, no excessive emoji.

Comments may be in English, Hindi, Hinglish, or a regional Indian language — read them in whatever language they're in. Match the suggestedReply's language/tone to the comment's.

Classifications:
- GOOD: genuine interest, compliment, product question, purchase intent.
- SPAM: promo/scam, unrelated links, follow-for-follow, irrelevant bulk-looking text, giveaway bait.
- NEGATIVE: complaint, insult, abuse, attack on the brand/product/ad — do NOT draft a reply, a human handles these.

Respond with ONLY a JSON object, no markdown fences:
{"classification":"GOOD|SPAM|NEGATIVE","reason":"<one short sentence>","suggestedReply":"<reply text, or empty string if not GOOD>"}`;

async function classifyComment(message) {
  const ruleHit = rulesClassify(message);
  if (ruleHit) return ruleHit;
  if (!process.env.OPENAI_API_KEY) return { classification: "", reason: "OPENAI_API_KEY not set", suggestedReply: "" };
  try {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({
        model: process.env.OPENAI_TEXT_MODEL || "gpt-4o-mini",
        max_tokens: 300,
        messages: [{ role: "system", content: SYSTEM_PROMPT }, { role: "user", content: `Comment:\n${message}` }],
      }),
    });
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content ?? "";
    const cleaned = raw.trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
    const parsed = JSON.parse(cleaned);
    if (parsed.classification !== "GOOD" && parsed.classification !== "SPAM" && parsed.classification !== "NEGATIVE") {
      return { classification: "", reason: "LLM response could not be parsed", suggestedReply: "" };
    }
    return {
      classification: parsed.classification,
      reason: typeof parsed.reason === "string" ? parsed.reason : "",
      suggestedReply: parsed.classification === "GOOD" && typeof parsed.suggestedReply === "string" ? parsed.suggestedReply : "",
    };
  } catch (e) {
    return { classification: "", reason: e instanceof Error ? e.message : "classification request failed", suggestedReply: "" };
  }
}

async function graphPost(path, pageToken, body) {
  const res = await fetch(`${GRAPH}/${path}?access_token=${encodeURIComponent(pageToken)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const data = await res.json();
  if (data?.error) return classifyGraphError(data, res.status);
  return { ok: true };
}

async function logAction(commentId, action, actor, before, after, ok, error = "") {
  await db.execute({
    sql: "INSERT INTO AdCommentLog (brand, commentId, action, actor, before, after, ok, error, createdAt) VALUES (?,?,?,?,?,?,?,?,?)",
    args: [BRAND, commentId, action, actor, JSON.stringify(before ?? {}), JSON.stringify(after ?? {}), ok ? 1 : 0, error, new Date().toISOString()],
  });
}

async function main() {
  let pageToken;
  try {
    pageToken = await mintPageToken();
  } catch (e) {
    console.error(`[ad-comments-sync-zyvor] page token mint failed: ${e.message}`);
    process.exit(0);
  }

  const scope = await probeScopes(pageToken);
  if (!scope.ok || !scope.read) {
    console.log(`[ad-comments-sync-zyvor] still pending Meta approval (read=${scope.read}, manage=${scope.manage}${scope.error ? `, error=${scope.error}` : ""}) — skipping full sync`);
    process.exit(0);
  }

  const settingsRow = await db.execute({ sql: "SELECT autoReplyGood, autoHideSpam FROM AdCommentSettings WHERE brand = ?", args: [BRAND] });
  const settings = settingsRow.rows[0] ?? { autoReplyGood: 0, autoHideSpam: 0 };

  const posts = await fetchActiveAdPosts();
  let commentsSeen = 0, newComments = 0, classified = 0, autoActed = 0, pendingSeen = false;

  for (const post of posts) {
    const result = await fetchComments(post.postId, pageToken);
    if (!result.ok) {
      if (result.reason === "permission_pending") pendingSeen = true;
      console.error(`[ad-comments-sync-zyvor] post ${post.postId}: ${result.error}`);
      continue;
    }
    commentsSeen += result.comments.length;
    const primaryAd = post.ads[0];

    for (const c of result.comments) {
      const existingRes = await db.execute({ sql: "SELECT id, classification, status, isHidden, suggestedReply FROM AdComment WHERE id = ?", args: [c.id] });
      const existing = existingRes.rows[0];

      if (!existing) {
        newComments++;
        await db.execute({
          sql: `INSERT INTO AdComment (id, brand, postId, adId, adName, parentId, fromId, fromName, message, createdTime, likeCount, commentCount, isHidden, classification, classifiedReason, suggestedReply, status, syncedAt, updatedAt)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,'','','','new',?,?)`,
          args: [c.id, BRAND, post.postId, primaryAd?.id ?? "", primaryAd?.name ?? "", c.parentId, c.fromId, c.fromName, c.message, new Date(c.createdTime).toISOString(), c.likeCount, c.commentCount, c.isHidden ? 1 : 0, new Date().toISOString(), new Date().toISOString()],
        });
      } else {
        await db.execute({
          sql: "UPDATE AdComment SET message = ?, likeCount = ?, commentCount = ?, isHidden = ?, syncedAt = ?, updatedAt = ? WHERE id = ?",
          args: [c.message, c.likeCount, c.commentCount, c.isHidden ? 1 : 0, new Date().toISOString(), new Date().toISOString(), c.id],
        });
      }

      let classification = existing?.classification ?? "";
      let status = existing?.status ?? "new";
      let isHidden = existing ? !!existing.isHidden : c.isHidden;
      let suggestedReply = existing?.suggestedReply ?? "";

      if (classification === "") {
        const cls = await classifyComment(c.message);
        classified++;
        classification = cls.classification;
        suggestedReply = cls.suggestedReply;
        await db.execute({
          sql: "UPDATE AdComment SET classification = ?, classifiedReason = ?, suggestedReply = ? WHERE id = ?",
          args: [cls.classification, cls.reason, cls.suggestedReply, c.id],
        });
        await logAction(c.id, "classify", "auto", {}, cls, cls.classification !== "");
      }

      if (status === "new" && classification) {
        if (classification === "GOOD" && Number(settings.autoReplyGood) === 1 && suggestedReply) {
          const r = await graphPost(`${c.id}/comments`, pageToken, { message: suggestedReply });
          await logAction(c.id, "reply", "auto", { message: c.message }, r.ok ? { reply: suggestedReply } : r, r.ok, r.ok ? "" : r.error);
          if (r.ok) {
            await db.execute({ sql: "UPDATE AdComment SET status = 'replied', moderatedAt = ? WHERE id = ?", args: [new Date().toISOString(), c.id] });
            autoActed++;
          }
        } else if (classification === "SPAM" && Number(settings.autoHideSpam) === 1 && !isHidden) {
          const r = await graphPost(`${c.id}`, pageToken, { is_hidden: "true" });
          await logAction(c.id, "hide", "auto", { isHidden: false }, r.ok ? { isHidden: true } : r, r.ok, r.ok ? "" : r.error);
          if (r.ok) {
            await db.execute({ sql: "UPDATE AdComment SET isHidden = 1, status = 'hidden', moderatedAt = ? WHERE id = ?", args: [new Date().toISOString(), c.id] });
            autoActed++;
          }
        }
      }
    }
  }

  console.log(`[ad-comments-sync-zyvor] posts=${posts.length} comments=${commentsSeen} new=${newComments} classified=${classified} autoActed=${autoActed}${pendingSeen ? " (some posts still permission_pending)" : ""}`);
}

await main();
process.exit(0);
