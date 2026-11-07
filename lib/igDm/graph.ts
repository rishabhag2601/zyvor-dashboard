// Instagram DMs through the Facebook Page (Messenger API for Instagram).
// Needs instagram_manage_messages on ZYVOR_ADS_TOKEN (granted 2026-11-07);
// the Page token comes from lib/adComments/pageToken.ts. Errors come back
// as-is, never as an empty inbox.
import { ZYVOR_PAGE_ID } from "../adComments/pageToken";

const GRAPH = "https://graph.facebook.com/v21.0";
export const ZYVOR_IG_ID = "17841427321687929";

export interface DmMessage {
  id: string;
  createdTime: string;
  fromId: string;
  fromUsername: string;
  text: string;
  attachments: { type: string; url: string }[];
}

export interface DmConversation {
  id: string;
  updatedTime: string;
  customer: { id: string; username: string } | null;
  messages: DmMessage[]; // newest first, as Graph returns them
}

type Graph<T> = { ok: true; data: T } | { ok: false; error: string; code?: number };

interface RawMsg {
  id: string;
  created_time: string;
  from?: { id: string; username?: string };
  message?: string;
  attachments?: { data?: { image_data?: { url?: string }; video_data?: { url?: string }; file_url?: string; mime_type?: string }[] };
  shares?: { data?: { link?: string }[] };
  story?: { reply_to?: { link?: string }; mention?: { link?: string } };
  is_unsupported?: boolean;
}

// Instagram does not give apps the content of some messages, e.g. a shared
// ad or post: Graph returns an empty message with is_unsupported. Kept as
// an attachment of this type so staff and the agent know something was sent.
export const UNSUPPORTED_ATTACHMENT = "unsupported";

function attachmentsOf(m: RawMsg): DmMessage["attachments"] {
  const out: DmMessage["attachments"] = [];
  for (const a of m.attachments?.data ?? []) {
    const url = a.image_data?.url ?? a.video_data?.url ?? a.file_url ?? "";
    out.push({ type: a.image_data ? "image" : a.video_data ? "video" : a.mime_type ?? "file", url });
  }
  for (const s of m.shares?.data ?? []) out.push({ type: "share", url: s.link ?? "" });
  if (m.story?.reply_to) out.push({ type: "story reply", url: m.story.reply_to.link ?? "" });
  if (m.story?.mention) out.push({ type: "story mention", url: m.story.mention.link ?? "" });
  if (m.is_unsupported && !out.length) out.push({ type: UNSUPPORTED_ATTACHMENT, url: "" });
  return out;
}

// Conversations updated in the last `days` days, each with its latest
// `perConversation` messages.
export async function fetchDmConversations(pageToken: string, days: number, perConversation = 25): Promise<Graph<DmConversation[]>> {
  const since = Date.now() - days * 86400_000;
  const out: DmConversation[] = [];
  let url =
    `${GRAPH}/${ZYVOR_PAGE_ID}/conversations?` +
    new URLSearchParams({
      platform: "instagram",
      fields: `id,updated_time,participants,messages.limit(${perConversation}){id,created_time,from,message,attachments,shares,story,is_unsupported}`,
      limit: "25",
      access_token: pageToken,
    });
  let pages = 0;
  while (url && pages < 8) {
    const res = await fetch(url);
    const data = await res.json();
    if (data?.error) return { ok: false, error: data.error.message ?? `HTTP ${res.status}`, code: data.error.code };
    let older = false;
    for (const c of (data.data ?? []) as { id: string; updated_time: string; participants?: { data?: { id: string; username?: string }[] }; messages?: { data?: RawMsg[] } }[]) {
      if (new Date(c.updated_time).getTime() < since) { older = true; continue; }
      const cust = (c.participants?.data ?? []).find((p) => p.id !== ZYVOR_IG_ID);
      out.push({
        id: c.id,
        updatedTime: c.updated_time,
        customer: cust ? { id: cust.id, username: cust.username ?? "" } : null,
        messages: (c.messages?.data ?? []).map((m) => ({
          id: m.id,
          createdTime: m.created_time,
          fromId: m.from?.id ?? "",
          fromUsername: m.from?.username ?? "",
          text: m.message ?? "",
          attachments: attachmentsOf(m),
        })),
      });
    }
    // Conversations come newest first: once one is older than the window, stop.
    url = older ? "" : data.paging?.next ?? "";
    pages++;
  }
  return { ok: true, data: out };
}

// Instagram allows a normal reply only within 24h of the customer's last
// message (the human-agent tag that extends it needs Meta approval).
export const DM_REPLY_WINDOW_MS = 24 * 3600_000;

export async function sendDm(pageToken: string, igsid: string, text: string): Promise<Graph<{ messageId: string }>> {
  const res = await fetch(`${GRAPH}/${ZYVOR_PAGE_ID}/messages?access_token=${encodeURIComponent(pageToken)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: igsid }, message: { text }, messaging_type: "RESPONSE" }),
  });
  const data = await res.json();
  if (data?.error) return { ok: false, error: data.error.message ?? `HTTP ${res.status}`, code: data.error.code };
  return { ok: true, data: { messageId: data.message_id ?? "" } };
}

// Instagram "private reply": one DM to the author of a comment on our
// post, allowed once per comment and within 7 days of it. Opens a normal
// DM conversation (the DM sync picks it up as one of ours).
export const PRIVATE_REPLY_WINDOW_MS = 7 * 86400_000;

export async function sendPrivateReply(pageToken: string, commentId: string, text: string): Promise<Graph<{ messageId: string }>> {
  const res = await fetch(`${GRAPH}/${ZYVOR_PAGE_ID}/messages?access_token=${encodeURIComponent(pageToken)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { comment_id: commentId }, message: { text } }),
  });
  const data = await res.json();
  if (data?.error) return { ok: false, error: data.error.message ?? `HTTP ${res.status}`, code: data.error.code };
  return { ok: true, data: { messageId: data.message_id ?? "" } };
}
