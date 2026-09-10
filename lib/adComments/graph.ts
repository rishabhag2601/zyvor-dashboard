// Real Graph API calls for ad-post comment read/moderate. Every call here is
// honest about *why* it failed — see GraphResult below — so callers (sync.ts,
// the API routes) can tell "Meta permission not granted yet" apart from
// "genuinely zero comments" or "some other error", per the no-fake-empty
// requirement this feature was built against.
import { getPageToken, invalidatePageToken } from "./pageToken";
import type { StoreId } from "../stores";

const GRAPH = "https://graph.facebook.com/v21.0";

// Deliberately NOT lib/meta.ts's getMetaContext(): that resolves via
// "{BRAND}_META_ACCESS_TOKEN" env / Setting("{brand}:meta_access_token"),
// which for Zyvor holds an old, separately-blocked token (the "API access
// blocked" app from before the Zyvor_Dashboard app fix — see
// project_zyvor_meta_sync_new_app_fix memory). The working token lives in
// ZYVOR_ADS_TOKEN, exactly what scripts/meta-sync-zyvor.mjs already resolves
// to — mirrored here instead of touching the shared lib/meta.ts (used by the
// Meta Ads dashboard page; not this feature's job to change that).
async function resolveAdsAuth(brand: StoreId): Promise<{ token: string; accountId: string } | null> {
  const p = brand.toUpperCase();
  const envToken = process.env[`${p}_ADS_TOKEN`];
  const envAccount = process.env[`${p}_META_AD_ACCOUNT_ID`];
  let token = envToken;
  let accountId = envAccount;
  if (!token || !accountId) {
    const { mainDb } = await import("../db");
    if (!token) {
      const row = await mainDb.setting.findUnique({ where: { key: `${brand}:meta_access_token` } });
      token = row?.value ?? undefined;
    }
    if (!accountId) {
      const row = await mainDb.setting.findUnique({ where: { key: `${brand}:meta_ad_account_id` } });
      accountId = row?.value ?? undefined;
    }
  }
  if (!token || !accountId) return null;
  return { token, accountId };
}

// Sequential-only Graph usage (no parallel fan-out anywhere in this module) is
// itself the main rate-limit guard; this extra gap just keeps a many-post sync
// from bursting requests back to back.
const CALL_GAP_MS = 150;
function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export type GraphFailReason = "permission_pending" | "token_error" | "not_configured" | "other";

export interface GraphError {
  ok: false;
  reason: GraphFailReason;
  error: string;
}

function classifyGraphError(data: { error?: { code?: number; message?: string } }, fallbackStatus: number): GraphError {
  const err = data?.error;
  const message = err?.message || `HTTP ${fallbackStatus}`;
  if (err?.code === 10) return { ok: false, reason: "permission_pending", error: message };
  if (err?.code === 190) return { ok: false, reason: "token_error", error: message };
  return { ok: false, reason: "other", error: message };
}

// ── Active ad posts (handles dark posts) ────────────────────────────────────

export interface AdPostRef {
  postId: string; // effective_object_story_id
  ads: { id: string; name: string }[];
}

interface AdNode {
  id: string;
  name: string;
  effective_status: string;
  creative?: { id: string; effective_object_story_id?: string };
}

export async function fetchActiveAdPosts(brand: StoreId): Promise<{ ok: true; posts: AdPostRef[] } | GraphError> {
  const ctx = await resolveAdsAuth(brand);
  if (!ctx) return { ok: false, reason: "not_configured", error: "Meta ads token/account not configured for this brand" };

  const byPost = new Map<string, AdPostRef>();
  let url =
    `${GRAPH}/act_${ctx.accountId}/ads?` +
    new URLSearchParams({
      fields: "id,name,effective_status,creative{id,effective_object_story_id}",
      // "filtering" (not "filter" — that name is for the comments edge's
      // stream/toplevel mode below, a different parameter entirely) is the
      // Marketing API's list-filter param for ads/adsets/campaigns.
      filtering: JSON.stringify([{ field: "effective_status", operator: "IN", value: ["ACTIVE"] }]),
      limit: "100",
      access_token: ctx.token,
    });

  let pages = 0;
  while (url && pages < 20) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) return classifyGraphError(data, res.status);
    for (const ad of (data.data ?? []) as AdNode[]) {
      const postId = ad.creative?.effective_object_story_id;
      if (!postId) continue; // e.g. catalog/dynamic ads with no underlying post — nothing to moderate
      const existing = byPost.get(postId);
      if (existing) existing.ads.push({ id: ad.id, name: ad.name });
      else byPost.set(postId, { postId, ads: [{ id: ad.id, name: ad.name }] });
    }
    url = data.paging?.next ?? "";
    pages++;
    if (url) await sleep(CALL_GAP_MS);
  }

  return { ok: true, posts: [...byPost.values()] };
}

// ── Comments on a post (incl. threaded replies via filter=stream) ──────────

export interface RawComment {
  id: string;
  message: string;
  fromId: string;
  fromName: string;
  createdTime: string;
  likeCount: number;
  commentCount: number;
  isHidden: boolean;
  parentId: string;
}

interface CommentNode {
  id: string;
  message?: string;
  from?: { id?: string; name?: string };
  created_time: string;
  like_count?: number;
  comment_count?: number;
  is_hidden?: boolean;
  parent?: { id?: string };
}

export async function fetchComments(
  postId: string,
  pageToken: string
): Promise<{ ok: true; comments: RawComment[] } | GraphError> {
  const comments: RawComment[] = [];
  let url =
    `${GRAPH}/${encodeURIComponent(postId)}/comments?` +
    new URLSearchParams({
      // "stream" (not the default "toplevel") returns replies too, each
      // carrying `parent`, so one call gives us the full thread for context.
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
    for (const c of (data.data ?? []) as CommentNode[]) {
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
    if (url) await sleep(CALL_GAP_MS);
  }

  return { ok: true, comments };
}

// ── Scope probe — the "are we live yet" indicator ───────────────────────────
// Cheap: one debug_token call on a freshly-minted Page token, inspected by the
// (known-working) ads token. No post/comment needed, so this works even on a
// brand-new page with zero ad posts.

export interface ScopeStatus {
  ok: boolean;
  read: boolean; // pages_read_user_content granted on the page token
  manage: boolean; // pages_manage_engagement granted on the page token
  error?: string;
  checkedAt: string;
}

let scopeCache: { status: ScopeStatus; at: number } | null = null;
const SCOPE_CACHE_MS = 60_000;

export async function probeScopeStatus(forceRefresh = false): Promise<ScopeStatus> {
  if (!forceRefresh && scopeCache && Date.now() - scopeCache.at < SCOPE_CACHE_MS) return scopeCache.status;

  const adsToken = process.env.ZYVOR_ADS_TOKEN;
  if (!adsToken) {
    const status: ScopeStatus = { ok: false, read: false, manage: false, error: "ZYVOR_ADS_TOKEN not set", checkedAt: new Date().toISOString() };
    scopeCache = { status, at: Date.now() };
    return status;
  }

  let status: ScopeStatus;
  try {
    const pageToken = await getPageToken(forceRefresh);
    const res = await fetch(
      `${GRAPH}/debug_token?` + new URLSearchParams({ input_token: pageToken, access_token: adsToken })
    );
    const data = await res.json();
    if (data?.error) {
      status = { ok: false, read: false, manage: false, error: data.error.message, checkedAt: new Date().toISOString() };
    } else {
      const scopes: string[] = data?.data?.scopes ?? [];
      status = {
        ok: true,
        read: scopes.includes("pages_read_user_content"),
        manage: scopes.includes("pages_manage_engagement"),
        checkedAt: new Date().toISOString(),
      };
    }
  } catch (e) {
    status = { ok: false, read: false, manage: false, error: e instanceof Error ? e.message : "network error", checkedAt: new Date().toISOString() };
  }

  scopeCache = { status, at: Date.now() };
  return status;
}

// ── Moderation actions — never called from an auto path for delete ─────────

export type ModerateResult = { ok: true } | GraphError;

async function graphPost(path: string, pageToken: string, body: Record<string, string>): Promise<ModerateResult> {
  const res = await fetch(`${GRAPH}/${path}?access_token=${encodeURIComponent(pageToken)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const data = await res.json();
  if (data?.error) return classifyGraphError(data, res.status);
  if (data === false) return { ok: false, reason: "other", error: "Graph API returned false" };
  return { ok: true };
}

export async function replyToComment(commentId: string, message: string, pageToken: string): Promise<ModerateResult> {
  return graphPost(`${commentId}/comments`, pageToken, { message });
}

export async function setCommentHidden(commentId: string, hidden: boolean, pageToken: string): Promise<ModerateResult> {
  return graphPost(`${commentId}`, pageToken, { is_hidden: String(hidden) });
}

export async function deleteComment(commentId: string, pageToken: string): Promise<ModerateResult> {
  const res = await fetch(`${GRAPH}/${commentId}?access_token=${encodeURIComponent(pageToken)}`, { method: "DELETE" });
  const data = await res.json();
  if (data?.error) return classifyGraphError(data, res.status);
  return { ok: true };
}

export { invalidatePageToken };
