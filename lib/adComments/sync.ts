// Orchestrates one full sync pass over the Facebook page and its linked
// Instagram account: mint the Page token, collect the posts to watch (active
// ads' posts incl. dark posts, plus organic posts from the last
// ORGANIC_DAYS days), read + upsert their comments, classify anything new,
// and act automatically only where the owner opted in: auto-reply per reply
// type once the agent has learned it (see autoReplyBlocker, learning.ts),
// auto-hide rule-detected SPAM, and auto-delete abuse / brand attacks /
// promo spam after an independent second check (owner, 2026-11-07).
//
// Honest-degradation contract: a platform whose scopes are missing is skipped
// and reported as permission_pending, and a post whose comment read fails
// keeps its existing AdComment rows untouched — we never overwrite real data
// with an empty result just because today's call failed.
import { getDb } from "../db";
import type { StoreId } from "../stores";
import {
  fetchActiveAdPosts,
  fetchComments,
  fetchIgAccount,
  fetchIgComments,
  fetchIgMediaInfo,
  fetchOrganicFbPosts,
  fetchOrganicIgMedia,
  probeScopeStatus,
  replyToComment,
  deleteComment,
  setCommentHidden,
  invalidatePageToken,
  type GraphError,
  type GraphFailReason,
  type Platform,
  type RawComment,
} from "./graph";
import { getPageToken, ZYVOR_PAGE_ID } from "./pageToken";
import { autoReplySafetyIssue, classifyComment, commentNeedsPerson, confirmAttack, factCheckReply, rulesClassify } from "./classify";
import { getAdCommentSettings } from "./settings";
import { getCatalog, productForPost, type CatalogProduct } from "./products";
import { getSocialAutoIntents, learnFromSocialReplies, recordSocialReply, socialLearningContext } from "./learning";
import { PRIVATE_REPLY_WINDOW_MS, sendPrivateReply } from "../igDm/graph";

const ORGANIC_DAYS = 30;
// LLM calls per run; a first sync with a big backlog drains over a few runs.
const MAX_CLASSIFY_PER_RUN = 40;
// Auto-replies per run, and their age limit: switching auto-reply on must
// not post onto weeks-old comments in one burst.
const MAX_AUTO_REPLIES_PER_RUN = 15;
const AUTO_REPLY_MAX_AGE_MS = 48 * 3600_000;
const AUTO_REPLY_PER_PERSON_MS = 24 * 3600_000;
const MAX_AUTO_DELETES_PER_RUN = 20;

export interface PlatformResult {
  ok: boolean;
  reason?: GraphFailReason;
  error?: string;
  postsSeen: number;
  commentsSeen: number;
}

export interface SyncResult {
  ok: boolean;
  reason?: GraphFailReason;
  error?: string;
  platforms?: Record<Platform, PlatformResult>;
  postsSeen?: number;
  commentsSeen?: number;
  newComments?: number;
  classified?: number;
  autoReplied?: number;
  autoHidden?: number;
  autoDeleted?: number;
  autoActed?: number;
  catalogError?: string;
  learnError?: string;
}

interface WatchedPost {
  platform: Platform;
  postId: string;
  source: "ad" | "organic";
  title: string;
  permalink: string;
  ads: { id: string; name: string; landingUrl: string }[];
}

async function logAction(
  brand: StoreId,
  commentId: string,
  action: string,
  actor: string,
  before: unknown,
  after: unknown,
  ok: boolean,
  error = ""
): Promise<void> {
  const db = getDb(brand);
  await db.adCommentLog.create({
    data: { brand, commentId, action, actor, before: JSON.stringify(before ?? {}), after: JSON.stringify(after ?? {}), ok, error },
  });
}


// Why a comment may NOT be auto-replied, or null when it may (before the
// fact check, which needs a model call and runs only at send time).
// Exported so the UI route can show the reason next to a waiting comment.
export function autoReplyBlocker(
  row: { status: string; classification: string; intent: string; answerable: boolean; parentId: string; createdTime: Date; message: string; suggestedReply: string; suggestedReplyEn: string; language: string; attackType: string; dmText: string; dmTextEn: string },
  opts: { autoIntents: string[]; prices: number[]; links: string[] },
  now = Date.now()
): string | null {
  if (row.status !== "new") return "already handled";
  if (row.classification !== "GOOD" || row.attackType) return "not a GOOD comment";
  if (!opts.autoIntents.includes(row.intent)) return `auto-reply is not switched on for ${row.intent || "this type"}`;
  if (!row.answerable) return "needs facts a person must check";
  if (row.parentId) return "reply inside a thread";
  if (now - row.createdTime.getTime() > AUTO_REPLY_MAX_AGE_MS) return "older than 48h";
  const needs = commentNeedsPerson(row.message, row.intent);
  if (needs) return needs;
  // The checks read English: the reply itself, or its literal translation.
  const english = !row.language || row.language.toLowerCase() === "english" ? row.suggestedReply : row.suggestedReplyEn;
  if (!english) return "the reply has no English translation to check";
  const safety = { prices: opts.prices, allowTrackLink: row.intent === "ORDER_STATUS", allowTexts: opts.links };
  const pub = autoReplySafetyIssue(english, safety) ?? (english === row.suggestedReply ? null : autoReplySafetyIssue(row.suggestedReply, safety));
  if (pub || !row.dmText) return pub;
  // The private DM (Instagram price/buy) gets the same checks.
  const dmEnglish = !row.language || row.language.toLowerCase() === "english" ? row.dmText : row.dmTextEn;
  if (!dmEnglish) return "the DM has no English translation to check";
  if (now - row.createdTime.getTime() > PRIVATE_REPLY_WINDOW_MS) return "older than 7 days: Instagram no longer allows a private reply";
  const dm = autoReplySafetyIssue(dmEnglish, { ...safety, maxLength: 600 }) ?? (dmEnglish === row.dmText ? null : autoReplySafetyIssue(row.dmText, { ...safety, maxLength: 600 }));
  return dm ? `DM: ${dm}` : null;
}

// Posts a comment's reply. For an Instagram price/buy comment the private
// DM goes first; if it fails the public "check your DMs" line is not posted
// (it would be untrue). Shared by the auto path and Approve & Send.
export async function postCommentReply(
  brand: StoreId,
  row: { id: string; platform: string; dmSentAt: Date | null },
  publicText: string,
  dmText: string,
  pageToken: string
): Promise<{ ok: true; dmSent: boolean } | { ok: false; error: string; stage: "dm" | "public" }> {
  let dmSent = false;
  if (dmText.trim() && row.platform === "instagram" && !row.dmSentAt) {
    const d = await sendPrivateReply(pageToken, row.id, dmText.trim());
    if (!d.ok) return { ok: false, error: `private DM failed: ${d.error}`, stage: "dm" };
    await getDb(brand).adComment.update({ where: { id: row.id }, data: { dmSentAt: new Date() } });
    dmSent = true;
  }
  const r = await replyToComment(row.platform as Platform, row.id, publicText, pageToken);
  if (!r.ok) return { ok: false, error: r.error, stage: "public" };
  return { ok: true, dmSent };
}

async function readComments(
  post: WatchedPost,
  pageToken: string
): Promise<{ ok: true; comments: RawComment[] } | GraphError> {
  return post.platform === "instagram" ? fetchIgComments(post.postId, pageToken) : fetchComments(post.postId, pageToken);
}

export async function syncAdComments(brand: StoreId): Promise<SyncResult> {
  const db = getDb(brand);

  // Prices for "kitne ka hai?". Without the catalog the agent still runs,
  // but gives no price (the post's product is unknown) and says why.
  let catalog: CatalogProduct[] = [];
  let catalogError: string | undefined;
  try {
    catalog = await getCatalog(brand);
  } catch (e) {
    catalogError = e instanceof Error ? e.message : "catalog fetch failed";
  }

  const scope = await probeScopeStatus(true);
  if (!scope.ok) return { ok: false, reason: "token_error", error: scope.error };
  if (!scope.read && !scope.igRead) {
    return { ok: false, reason: "permission_pending", error: `token lacks ${scope.missing.join(", ")}` };
  }

  const adsResult = await fetchActiveAdPosts(brand);
  if (!adsResult.ok) return { ok: false, reason: adsResult.reason, error: adsResult.error };

  let pageToken: string;
  try {
    pageToken = await getPageToken();
  } catch (e) {
    return { ok: false, reason: "token_error", error: e instanceof Error ? e.message : "failed to mint page token" };
  }

  const platforms: Record<Platform, PlatformResult> = {
    facebook: { ok: true, postsSeen: 0, commentsSeen: 0 },
    instagram: { ok: true, postsSeen: 0, commentsSeen: 0 },
  };
  const fail = (p: Platform, reason: GraphFailReason, error: string) => {
    platforms[p].ok = false;
    platforms[p].reason = reason;
    platforms[p].error = error;
  };

  // ── Collect watched posts. An ad's post that is also a recent organic post
  // counts once, as "ad". ──
  const watched = new Map<string, WatchedPost>();
  const ownIds = new Set<string>([ZYVOR_PAGE_ID]);
  let igUsername = "";

  if (scope.read) {
    for (const p of adsResult.posts) {
      watched.set(p.postId, { platform: "facebook", postId: p.postId, source: "ad", title: p.ads[0]?.name ?? "", permalink: "", ads: p.ads });
    }
    const organic = await fetchOrganicFbPosts(pageToken, ORGANIC_DAYS);
    if (!organic.ok) fail("facebook", organic.reason, organic.error);
    else {
      for (const p of organic.posts) {
        const w = watched.get(p.postId);
        if (w) w.permalink = p.permalink;
        else watched.set(p.postId, { platform: "facebook", postId: p.postId, source: "organic", title: p.title, permalink: p.permalink, ads: [] });
      }
    }
  } else {
    fail("facebook", "permission_pending", "token lacks pages_read_user_content");
  }

  if (scope.igRead) {
    const ig = await fetchIgAccount(pageToken);
    if (!ig.ok) fail("instagram", ig.reason, ig.error);
    else if (!ig.account) fail("instagram", "not_configured", "no Instagram account is linked to the Facebook page");
    else {
      ownIds.add(ig.account.id);
      igUsername = ig.account.username;
      const organic = await fetchOrganicIgMedia(ig.account.id, pageToken, ORGANIC_DAYS);
      if (!organic.ok) fail("instagram", organic.reason, organic.error);
      const organicById = new Map(organic.ok ? organic.posts.map((p) => [p.postId, p]) : []);
      for (const m of adsResult.igMedia) {
        const o = organicById.get(m.postId);
        const info = o ? { permalink: o.permalink, title: o.title } : await fetchIgMediaInfo(m.postId, pageToken);
        watched.set(m.postId, { platform: "instagram", postId: m.postId, source: "ad", title: m.ads[0]?.name ?? info.title, permalink: info.permalink, ads: m.ads });
      }
      for (const p of organicById.values()) {
        if (!watched.has(p.postId)) watched.set(p.postId, { platform: "instagram", postId: p.postId, source: "organic", title: p.title, permalink: p.permalink, ads: [] });
      }
    }
  } else {
    fail("instagram", "permission_pending", "token lacks instagram_basic / instagram_manage_comments");
  }

  // ── Read + upsert comments ──
  let commentsSeen = 0;
  let newComments = 0;

  for (const post of watched.values()) {
    platforms[post.platform].postsSeen++;
    let result = await readComments(post, pageToken);
    if (!result.ok && result.reason === "token_error") {
      invalidatePageToken();
      try {
        pageToken = await getPageToken(true);
        result = await readComments(post, pageToken);
      } catch (e) {
        fail(post.platform, "token_error", e instanceof Error ? e.message : "token refresh failed");
        continue;
      }
    }
    if (!result.ok) {
      fail(post.platform, result.reason, result.error);
      continue; // leave this post's existing rows exactly as they were
    }

    platforms[post.platform].commentsSeen += result.comments.length;
    commentsSeen += result.comments.length;
    const primaryAd = post.ads[0];
    const productId = productForPost(catalog, post.ads.find((a) => a.landingUrl)?.landingUrl ?? "", post.title);

    for (const c of result.comments) {
      // Our own replies (from the page / IG account) are not customer
      // comments. They only tell us the parent is already answered, e.g.
      // by staff replying in Meta Business Suite.
      if (ownIds.has(c.fromId) || (igUsername && post.platform === "instagram" && c.fromName === igUsername)) {
        if (c.parentId) {
          const parent = await db.adComment.findFirst({ where: { id: c.parentId, brand, status: "new" } });
          const done = await db.adComment.updateMany({
            where: { id: c.parentId, brand, status: "new" },
            data: { status: "replied", repliedBy: "meta", replyText: c.message, moderatedAt: new Date() },
          });
          // A reply typed on Meta is a lesson too: the agent's draft vs what the team wrote.
          if (parent && done.count === 1 && c.message.trim()) {
            await recordSocialReply(brand, { channel: "comment", refId: parent.id, intent: parent.intent, language: parent.language, customerText: parent.message, aiDraft: parent.suggestedReply, finalReply: c.message, sentBy: "meta" });
          }
        }
        continue;
      }

      const existing = await db.adComment.findUnique({ where: { id: c.id }, select: { id: true } });
      await db.adComment.upsert({
        where: { id: c.id },
        update: {
          message: c.message,
          likeCount: c.likeCount,
          commentCount: c.commentCount,
          isHidden: c.isHidden,
          postTitle: post.title,
          ...(productId ? { productId } : {}),
          ...(c.permalink || post.permalink ? { permalink: c.permalink || post.permalink } : {}),
          syncedAt: new Date(),
        },
        create: {
          id: c.id,
          brand,
          postId: post.postId,
          platform: post.platform,
          source: post.source,
          postTitle: post.title,
          permalink: c.permalink || post.permalink,
          adId: primaryAd?.id ?? "",
          adName: primaryAd?.name ?? "",
          productId,
          parentId: c.parentId,
          fromId: c.fromId,
          fromName: c.fromName,
          message: c.message,
          createdTime: new Date(c.createdTime),
          likeCount: c.likeCount,
          commentCount: c.commentCount,
          isHidden: c.isHidden,
        },
      });
      if (!existing) newComments++;
    }
  }

  // ── Classify (once per comment id — a row already carrying a
  // classification is never re-sent to the LLM) ──
  let classified = 0;
  const unclassified = await db.adComment.findMany({
    where: { brand, classification: "", status: "new" },
    orderBy: { createdTime: "desc" },
    take: MAX_CLASSIFY_PER_RUN,
  });
  for (const row of unclassified) {
    const parent = row.parentId ? await db.adComment.findUnique({ where: { id: row.parentId }, select: { message: true } }) : null;
    const cls = await classifyComment(row.message, {
      platform: row.platform as Platform,
      postTitle: row.postTitle || row.adName,
      parentMessage: parent?.message,
      product: catalog.find((p) => p.id === row.productId) ?? null,
      catalog,
      learning: await socialLearningContext(brand, row.message),
    });
    classified++;
    await db.adComment.update({
      where: { id: row.id },
      data: {
        classification: cls.classification,
        intent: cls.intent,
        answerable: cls.answerable,
        classifiedReason: cls.reason,
        suggestedReply: cls.suggestedReply,
        language: cls.language,
        messageEn: cls.messageEn,
        suggestedReplyEn: cls.suggestedReplyEn,
        dmText: cls.dmText,
        dmTextEn: cls.dmTextEn,
        attackType: cls.attackType,
        // Tag-only comments need nothing from us; keep them out of the queue.
        ...(cls.intent === "TAG" ? { status: "dismissed", moderatedAt: new Date() } : {}),
      },
    });
    await logAction(brand, row.id, "classify", "auto", {}, cls, cls.classification !== "");
  }

  // ── Auto-modes. They act on any comment still at status "new", not just
  // ones classified this pass, so switching a toggle on also covers the
  // recent backlog (auto-reply stays limited to the last 48h). ──
  const settings = await getAdCommentSettings(brand);
  let autoReplied = 0;
  let autoHidden = 0;
  const canManage: Record<Platform, boolean> = { facebook: scope.manage, instagram: scope.igManage };

  // Auto-delete first: an attack must never get a reply or sit visible.
  let autoDeleted = 0;
  if (settings.autoDeleteAttacks) {
    const attacks = await db.adComment.findMany({ where: { brand, attackType: { not: "" }, status: { in: ["new", "hidden"] } }, orderBy: { createdTime: "desc" }, take: MAX_AUTO_DELETES_PER_RUN });
    for (const row of attacks) {
      if (!canManage[row.platform as Platform]) continue;
      let check: { ok: boolean; why: string };
      try {
        check = await confirmAttack(row.message, row.messageEn);
      } catch (e) {
        await logAction(brand, row.id, "delete-check", "auto", { message: row.message }, {}, false, e instanceof Error ? e.message : "check failed");
        continue; // try again next run
      }
      if (!check.ok) {
        // Second opinion says keep it: a person decides, and it is not re-checked every run.
        await db.adComment.update({ where: { id: row.id }, data: { attackType: "" } });
        await logAction(brand, row.id, "delete-skipped", "auto", { message: row.message, attackType: row.attackType }, { why: check.why }, true);
        continue;
      }
      const r = await deleteComment(row.id, pageToken);
      // The log keeps the full text: the comment itself is gone from Meta.
      await logAction(brand, row.id, "delete", "auto", { message: row.message, messageEn: row.messageEn, fromName: row.fromName, attackType: row.attackType, why: check.why }, r.ok ? { deleted: true } : r, r.ok, r.ok ? "" : r.error);
      if (r.ok) {
        await db.adComment.update({ where: { id: row.id }, data: { status: "deleted", moderatedAt: new Date() } });
        autoDeleted++;
      }
    }
  }

  const autoIntents = await getSocialAutoIntents(brand);
  if (autoIntents.length) {
    const prices = catalog.map((p) => p.price);
    const links = catalog.map((p) => p.url);
    const candidates = await db.adComment.findMany({
      where: { brand, status: "new", classification: "GOOD", parentId: "", intent: { in: autoIntents }, createdTime: { gte: new Date(Date.now() - AUTO_REPLY_MAX_AGE_MS) } },
      orderBy: { createdTime: "asc" },
    });
    for (const row of candidates) {
      if (autoReplied >= MAX_AUTO_REPLIES_PER_RUN) break;
      if (!canManage[row.platform as Platform]) continue;
      if (autoReplyBlocker(row, { autoIntents, prices, links })) continue;
      // At most one automatic reply per person per day, across all posts.
      if (row.fromId) {
        const recent = await db.adComment.count({
          where: { brand, fromId: row.fromId, repliedBy: "auto", moderatedAt: { gte: new Date(Date.now() - AUTO_REPLY_PER_PERSON_MS) } },
        });
        if (recent > 0) continue;
      }
      // A second model checks the reply's facts; any doubt leaves it for a person.
      const english = !row.language || row.language.toLowerCase() === "english" ? row.suggestedReply : row.suggestedReplyEn;
      let issue: string | null;
      try {
        const dmEnglish = row.dmText ? row.dmTextEn || row.dmText : "";
        issue = await factCheckReply(row.messageEn || row.message, dmEnglish ? `PUBLIC REPLY: ${english}\nPRIVATE DM SENT WITH IT: ${dmEnglish}` : english, { product: catalog.find((p) => p.id === row.productId) ?? null, catalog });
      } catch (e) {
        issue = `fact check failed: ${e instanceof Error ? e.message : "error"}`;
      }
      if (issue) {
        await logAction(brand, row.id, "auto-reply-held", "auto", { reply: row.suggestedReply }, { issue }, true);
        await db.adComment.update({ where: { id: row.id }, data: { answerable: false, classifiedReason: `${row.classifiedReason} [held: ${issue}]`.trim() } });
        continue;
      }
      // Claim the row first, so an overlapping manual sync cannot post twice.
      const claim = await db.adComment.updateMany({ where: { id: row.id, status: "new" }, data: { status: "replying" } });
      if (claim.count !== 1) continue;
      const r = await postCommentReply(brand, row, row.suggestedReply, row.dmText, pageToken);
      await logAction(brand, row.id, "reply", "auto", { message: row.message, intent: row.intent }, r.ok ? { reply: row.suggestedReply, dm: r.dmSent ? row.dmText : "" } : r, r.ok, r.ok ? "" : r.error);
      await db.adComment.update({
        where: { id: row.id },
        data: r.ok
          ? { status: "replied", repliedBy: "auto", replyText: row.suggestedReply, moderatedAt: new Date() }
          : { status: "new" },
      });
      if (r.ok) autoReplied++;
    }
  }

  if (settings.autoHideSpam) {
    const spam = await db.adComment.findMany({ where: { brand, status: "new", classification: "SPAM", isHidden: false } });
    for (const row of spam) {
      if (!canManage[row.platform as Platform]) continue;
      // Only spam the deterministic rules caught (links, phone numbers, promo
      // phrasing) is hidden automatically. The model has called real
      // customer questions SPAM ("Is COD available?"), so its SPAM waits.
      if (rulesClassify(row.message)?.classification !== "SPAM") continue;
      const r = await setCommentHidden(row.platform as Platform, row.id, true, pageToken);
      await logAction(brand, row.id, "hide", "auto", { isHidden: false }, r.ok ? { isHidden: true } : r, r.ok, r.ok ? "" : r.error);
      if (r.ok) {
        await db.adComment.update({ where: { id: row.id }, data: { isHidden: true, status: "hidden", moderatedAt: new Date() } });
        autoHidden++;
      }
    }
  }

  // Turn the team's latest replies into style rules for the next drafts.
  let learnError: string | undefined;
  try {
    await learnFromSocialReplies(brand);
  } catch (e) {
    learnError = e instanceof Error ? e.message : "learning failed";
  }

  const failed = (Object.values(platforms) as PlatformResult[]).filter((p) => !p.ok);
  const totals = {
    platforms,
    postsSeen: watched.size,
    commentsSeen,
    newComments,
    classified,
    autoReplied,
    autoHidden,
    autoDeleted,
    autoActed: autoReplied + autoHidden + autoDeleted,
    catalogError,
    learnError,
  };
  if (failed.length) {
    const first = failed.find((p) => p.reason !== "permission_pending") ?? failed[0];
    return { ok: false, reason: first.reason, error: failed.map((p) => p.error).join("; "), ...totals };
  }
  return { ok: true, ...totals };
}
