// Orchestrates one full sync pass: mint the Page token, pull active-ad posts
// (incl. dark posts), read + upsert their comments, classify anything new,
// and — only if the user has opted in via Settings — auto-reply to GOOD or
// auto-hide SPAM. Auto-delete never exists as a code path, on purpose.
//
// Honest-degradation contract: if a post's comment read comes back
// permission_pending (Graph #10 — scopes not yet approved), existing
// AdComment rows for that post are left untouched — we never overwrite real
// data with an empty result just because today's call failed. The overall
// result surfaces `reason: "permission_pending"` so the UI can show the real
// banner instead of an empty state that looks like "no spam here."
import { getDb } from "../db";
import type { StoreId } from "../stores";
import {
  fetchActiveAdPosts,
  fetchComments,
  replyToComment,
  setCommentHidden,
  invalidatePageToken,
  type GraphFailReason,
} from "./graph";
import { getPageToken } from "./pageToken";
import { classifyComment } from "./classify";
import { getAdCommentSettings } from "./settings";

export interface SyncResult {
  ok: boolean;
  reason?: GraphFailReason;
  error?: string;
  postsSeen?: number;
  commentsSeen?: number;
  newComments?: number;
  classified?: number;
  autoActed?: number;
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

export async function syncAdComments(brand: StoreId): Promise<SyncResult> {
  const db = getDb(brand);

  const postsResult = await fetchActiveAdPosts(brand);
  if (!postsResult.ok) return { ok: false, reason: postsResult.reason, error: postsResult.error };

  let pageToken: string;
  try {
    pageToken = await getPageToken();
  } catch (e) {
    return { ok: false, reason: "token_error", error: e instanceof Error ? e.message : "failed to mint page token" };
  }

  const settings = await getAdCommentSettings(brand);

  let commentsSeen = 0;
  let newComments = 0;
  let classified = 0;
  let autoActed = 0;
  let sawPermissionPending = false;
  let lastError = "";
  let lastReason: GraphFailReason | undefined;

  for (const post of postsResult.posts) {
    let result = await fetchComments(post.postId, pageToken);
    if (!result.ok && result.reason === "token_error") {
      invalidatePageToken();
      try {
        pageToken = await getPageToken(true);
        result = await fetchComments(post.postId, pageToken);
      } catch (e) {
        lastReason = "token_error";
        lastError = e instanceof Error ? e.message : "token refresh failed";
        continue;
      }
    }
    if (!result.ok) {
      if (result.reason === "permission_pending") sawPermissionPending = true;
      lastReason = result.reason;
      lastError = result.error;
      continue; // leave this post's existing rows exactly as they were
    }

    commentsSeen += result.comments.length;
    const primaryAd = post.ads[0];

    for (const c of result.comments) {
      const existing = await db.adComment.findUnique({ where: { id: c.id } });
      let row = await db.adComment.upsert({
        where: { id: c.id },
        update: {
          message: c.message,
          likeCount: c.likeCount,
          commentCount: c.commentCount,
          isHidden: c.isHidden,
          syncedAt: new Date(),
        },
        create: {
          id: c.id,
          brand,
          postId: post.postId,
          adId: primaryAd?.id ?? "",
          adName: primaryAd?.name ?? "",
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

      // Classify once per comment id — a row already carrying a
      // classification is never re-sent to the LLM (dedupe requirement).
      if (row.classification === "") {
        const cls = await classifyComment(row.message);
        classified++;
        row = await db.adComment.update({
          where: { id: row.id },
          data: { classification: cls.classification, classifiedReason: cls.reason, suggestedReply: cls.suggestedReply },
        });
        await logAction(brand, row.id, "classify", "auto", {}, cls, cls.classification !== "");
      }

      // Auto-modes act on any comment still sitting at status "new" — not
      // just ones classified this pass — so flipping a toggle on also drains
      // the existing backlog, not just future comments.
      if (row.status === "new" && row.classification) {
        if (row.classification === "GOOD" && settings.autoReplyGood && row.suggestedReply) {
          const r = await replyToComment(row.id, row.suggestedReply, pageToken);
          await logAction(brand, row.id, "reply", "auto", { message: row.message }, r.ok ? { reply: row.suggestedReply } : r, r.ok, r.ok ? "" : r.error);
          if (r.ok) {
            await db.adComment.update({ where: { id: row.id }, data: { status: "replied", moderatedAt: new Date() } });
            autoActed++;
          }
        } else if (row.classification === "SPAM" && settings.autoHideSpam && !row.isHidden) {
          const r = await setCommentHidden(row.id, true, pageToken);
          await logAction(brand, row.id, "hide", "auto", { isHidden: false }, r.ok ? { isHidden: true } : r, r.ok, r.ok ? "" : r.error);
          if (r.ok) {
            await db.adComment.update({ where: { id: row.id }, data: { isHidden: true, status: "hidden", moderatedAt: new Date() } });
            autoActed++;
          }
        }
      }
    }
  }

  if (sawPermissionPending) {
    return { ok: false, reason: "permission_pending", error: lastError, postsSeen: postsResult.posts.length, commentsSeen, newComments, classified, autoActed };
  }
  if (lastReason) {
    return { ok: false, reason: lastReason, error: lastError, postsSeen: postsResult.posts.length, commentsSeen, newComments, classified, autoActed };
  }

  return { ok: true, postsSeen: postsResult.posts.length, commentsSeen, newComments, classified, autoActed };
}
