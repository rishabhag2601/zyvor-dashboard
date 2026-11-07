// Real Graph API calls for comment read/moderate on the Facebook page and the
// linked Instagram account (active ads' posts + recent organic posts). Every call here is
// honest about *why* it failed — see GraphResult below — so callers (sync.ts,
// the API routes) can tell "Meta permission not granted yet" apart from
// "genuinely zero comments" or "some other error", per the no-fake-empty
// requirement this feature was built against.
import { getPageToken, invalidatePageToken, ZYVOR_PAGE_ID } from "./pageToken";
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
  // #10 (FB) and #200 (IG, "requires instagram_manage_comments") both mean a
  // scope this token lacks.
  if (err?.code === 10 || (err?.code === 200 && /permission|requires/i.test(message))) return { ok: false, reason: "permission_pending", error: message };
  if (err?.code === 190) return { ok: false, reason: "token_error", error: message };
  return { ok: false, reason: "other", error: message };
}

// ── Active ad posts (handles dark posts) ────────────────────────────────────

export interface AdPostRef {
  postId: string; // FB: effective_object_story_id; IG: effective_instagram_media_id
  ads: { id: string; name: string; landingUrl: string }[];
}

interface AdNode {
  id: string;
  name: string;
  effective_status: string;
  creative?: { id: string; effective_object_story_id?: string; effective_instagram_media_id?: string; [k: string]: unknown };
}

// The product page an ad sends people to (link ads, video CTAs and dynamic
// creative all keep it in different fields), so price replies know the product.
function landingUrlOf(ad: AdNode): string {
  const m = JSON.stringify(ad.creative ?? {}).replace(/\\\//g, "/").match(/https?:\/\/[^"\s]*\/products\/[^"\s?#]+/);
  return m ? m[0] : "";
}

// One ad can run on both placements: its Facebook post and its Instagram
// media are separate objects with separate comment threads.
export async function fetchActiveAdPosts(
  brand: StoreId
): Promise<{ ok: true; posts: AdPostRef[]; igMedia: AdPostRef[] } | GraphError> {
  const ctx = await resolveAdsAuth(brand);
  if (!ctx) return { ok: false, reason: "not_configured", error: "Meta ads token/account not configured for this brand" };

  const byPost = new Map<string, AdPostRef>();
  const byMedia = new Map<string, AdPostRef>();
  const add = (map: Map<string, AdPostRef>, id: string, ad: AdNode) => {
    const existing = map.get(id);
    const ref = { id: ad.id, name: ad.name, landingUrl: landingUrlOf(ad) };
    if (existing) existing.ads.push(ref);
    else map.set(id, { postId: id, ads: [ref] });
  };
  let url =
    `${GRAPH}/act_${ctx.accountId}/ads?` +
    new URLSearchParams({
      fields: "id,name,effective_status,creative{id,effective_object_story_id,effective_instagram_media_id,object_story_spec{link_data{link},video_data{call_to_action}},asset_feed_spec{link_urls},link_url}",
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
      // Catalog/dynamic ads can have no underlying post — nothing to moderate.
      if (ad.creative?.effective_object_story_id) add(byPost, ad.creative.effective_object_story_id, ad);
      if (ad.creative?.effective_instagram_media_id) add(byMedia, ad.creative.effective_instagram_media_id, ad);
    }
    url = data.paging?.next ?? "";
    pages++;
    if (url) await sleep(CALL_GAP_MS);
  }

  return { ok: true, posts: [...byPost.values()], igMedia: [...byMedia.values()] };
}

// ── Recent organic posts ────────────────────────────────────────────────────

export interface OrganicPostRef {
  postId: string;
  title: string; // first line of the caption
  permalink: string;
}

function captionTitle(text: string | undefined): string {
  const first = (text ?? "").split("\n").find((l) => l.trim()) ?? "";
  return first.trim().slice(0, 80);
}

// Page posts published in the last `days` days. Needs only
// pages_read_engagement, which the token already has.
export async function fetchOrganicFbPosts(pageToken: string, days: number): Promise<{ ok: true; posts: OrganicPostRef[] } | GraphError> {
  const since = Math.floor((Date.now() - days * 86400_000) / 1000);
  const posts: OrganicPostRef[] = [];
  let url =
    `${GRAPH}/${ZYVOR_PAGE_ID}/posts?` +
    new URLSearchParams({ fields: "id,message,permalink_url,created_time", since: String(since), limit: "50", access_token: pageToken });
  let pages = 0;
  while (url && pages < 5) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) return classifyGraphError(data, res.status);
    for (const p of (data.data ?? []) as { id: string; message?: string; permalink_url?: string }[]) {
      posts.push({ postId: p.id, title: captionTitle(p.message), permalink: p.permalink_url ?? "" });
    }
    url = data.paging?.next ?? "";
    pages++;
    if (url) await sleep(CALL_GAP_MS);
  }
  return { ok: true, posts };
}

export interface IgAccount {
  id: string;
  username: string;
}

// The Instagram professional account linked to the Facebook page. Reading
// this field needs instagram_basic; without it Graph silently omits it.
export async function fetchIgAccount(pageToken: string): Promise<{ ok: true; account: IgAccount | null } | GraphError> {
  const res = await fetch(
    `${GRAPH}/${ZYVOR_PAGE_ID}?` + new URLSearchParams({ fields: "instagram_business_account{id,username}", access_token: pageToken })
  );
  const data = await res.json();
  if (data?.error) return classifyGraphError(data, res.status);
  const a = data.instagram_business_account;
  return { ok: true, account: a?.id ? { id: a.id, username: a.username ?? "" } : null };
}

// IG media posted in the last `days` days (the edge is newest first, so stop
// at the first older item).
export async function fetchOrganicIgMedia(
  igUserId: string,
  pageToken: string,
  days: number
): Promise<{ ok: true; posts: OrganicPostRef[] } | GraphError> {
  const cutoff = Date.now() - days * 86400_000;
  const posts: OrganicPostRef[] = [];
  let url =
    `${GRAPH}/${igUserId}/media?` +
    new URLSearchParams({ fields: "id,caption,permalink,timestamp", limit: "50", access_token: pageToken });
  let pages = 0;
  while (url && pages < 5) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) return classifyGraphError(data, res.status);
    let reachedOld = false;
    for (const m of (data.data ?? []) as { id: string; caption?: string; permalink?: string; timestamp: string }[]) {
      if (new Date(m.timestamp).getTime() < cutoff) {
        reachedOld = true;
        break;
      }
      posts.push({ postId: m.id, title: captionTitle(m.caption), permalink: m.permalink ?? "" });
    }
    url = reachedOld ? "" : data.paging?.next ?? "";
    pages++;
    if (url) await sleep(CALL_GAP_MS);
  }
  return { ok: true, posts };
}

// Caption + permalink of one IG media (used for ad media, which the ads edge
// does not describe).
export async function fetchIgMediaInfo(mediaId: string, pageToken: string): Promise<{ permalink: string; title: string }> {
  try {
    const res = await fetch(`${GRAPH}/${mediaId}?` + new URLSearchParams({ fields: "permalink,caption", access_token: pageToken }));
    const data = await res.json();
    if (data?.error) return { permalink: "", title: "" };
    return { permalink: data.permalink ?? "", title: captionTitle(data.caption) };
  } catch {
    return { permalink: "", title: "" };
  }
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
  permalink: string;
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
  permalink_url?: string;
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
      fields: "id,message,from,created_time,like_count,comment_count,is_hidden,parent,permalink_url",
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
        permalink: c.permalink_url ?? "",
      });
    }
    url = data.paging?.next ?? "";
    pages++;
    if (url) await sleep(CALL_GAP_MS);
  }

  return { ok: true, comments };
}

// ── Comments on an Instagram media (top-level + replies) ───────────────────

interface IgCommentNode {
  id: string;
  text?: string;
  timestamp: string;
  like_count?: number;
  hidden?: boolean;
  username?: string;
  from?: { id?: string; username?: string };
  replies?: { data?: IgCommentNode[] };
}

function igRaw(c: IgCommentNode, parentId: string): RawComment {
  return {
    id: c.id,
    message: c.text ?? "",
    fromId: c.from?.id ?? "",
    fromName: c.from?.username ?? c.username ?? "(unknown)",
    createdTime: c.timestamp,
    likeCount: c.like_count ?? 0,
    commentCount: c.replies?.data?.length ?? 0,
    isHidden: !!c.hidden,
    parentId,
    permalink: "",
  };
}

export async function fetchIgComments(mediaId: string, pageToken: string): Promise<{ ok: true; comments: RawComment[] } | GraphError> {
  const comments: RawComment[] = [];
  const fields = "id,text,timestamp,like_count,hidden,username,from{id,username}";
  let url =
    `${GRAPH}/${mediaId}/comments?` +
    new URLSearchParams({ fields: `${fields},replies{${fields}}`, limit: "50", access_token: pageToken });
  let pages = 0;
  while (url && pages < 20) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) return classifyGraphError(data, res.status);
    for (const c of (data.data ?? []) as IgCommentNode[]) {
      comments.push(igRaw(c, ""));
      for (const r of c.replies?.data ?? []) comments.push(igRaw(r, c.id));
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
  igRead: boolean; // instagram_basic + instagram_manage_comments (IG needs manage_comments even to read)
  igManage: boolean; // same pair: reply/hide/delete on IG use instagram_manage_comments
  missing: string[]; // every scope this feature needs that the token lacks
  error?: string;
  checkedAt: string;
}

export const REQUIRED_SCOPES = ["pages_read_user_content", "pages_manage_engagement", "instagram_basic", "instagram_manage_comments"];

let scopeCache: { status: ScopeStatus; at: number } | null = null;
const SCOPE_CACHE_MS = 60_000;

export async function probeScopeStatus(forceRefresh = false): Promise<ScopeStatus> {
  if (!forceRefresh && scopeCache && Date.now() - scopeCache.at < SCOPE_CACHE_MS) return scopeCache.status;

  const adsToken = process.env.ZYVOR_ADS_TOKEN;
  if (!adsToken) {
    const status: ScopeStatus = { ok: false, read: false, manage: false, igRead: false, igManage: false, missing: [...REQUIRED_SCOPES], error: "ZYVOR_ADS_TOKEN not set", checkedAt: new Date().toISOString() };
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
      status = { ok: false, read: false, manage: false, igRead: false, igManage: false, missing: [...REQUIRED_SCOPES], error: data.error.message, checkedAt: new Date().toISOString() };
    } else {
      const scopes: string[] = data?.data?.scopes ?? [];
      const ig = scopes.includes("instagram_basic") && scopes.includes("instagram_manage_comments");
      status = {
        ok: true,
        read: scopes.includes("pages_read_user_content"),
        manage: scopes.includes("pages_manage_engagement"),
        igRead: ig,
        igManage: ig,
        missing: REQUIRED_SCOPES.filter((x) => !scopes.includes(x)),
        checkedAt: new Date().toISOString(),
      };
    }
  } catch (e) {
    status = { ok: false, read: false, manage: false, igRead: false, igManage: false, missing: [...REQUIRED_SCOPES], error: e instanceof Error ? e.message : "network error", checkedAt: new Date().toISOString() };
  }

  scopeCache = { status, at: Date.now() };
  return status;
}

// ── Moderation actions — never called from an auto path for delete ─────────

export type Platform = "facebook" | "instagram";
export type ModerateResult = { ok: true; id?: string } | GraphError;

async function graphPost(path: string, pageToken: string, body: Record<string, string>): Promise<ModerateResult> {
  const res = await fetch(`${GRAPH}/${path}?access_token=${encodeURIComponent(pageToken)}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body),
  });
  const data = await res.json();
  if (data?.error) return classifyGraphError(data, res.status);
  if (data === false) return { ok: false, reason: "other", error: "Graph API returned false" };
  return { ok: true, id: typeof data?.id === "string" ? data.id : undefined };
}

// FB replies go on the comment's own comments edge; IG uses /replies.
export async function replyToComment(platform: Platform, commentId: string, message: string, pageToken: string): Promise<ModerateResult> {
  return graphPost(platform === "instagram" ? `${commentId}/replies` : `${commentId}/comments`, pageToken, { message });
}

export async function setCommentHidden(platform: Platform, commentId: string, hidden: boolean, pageToken: string): Promise<ModerateResult> {
  return graphPost(`${commentId}`, pageToken, platform === "instagram" ? { hide: String(hidden) } : { is_hidden: String(hidden) });
}

export async function deleteComment(commentId: string, pageToken: string): Promise<ModerateResult> {
  const res = await fetch(`${GRAPH}/${commentId}?access_token=${encodeURIComponent(pageToken)}`, { method: "DELETE" });
  const data = await res.json();
  if (data?.error) return classifyGraphError(data, res.status);
  return { ok: true };
}

export { invalidatePageToken };
