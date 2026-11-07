// One pass over Zyvor's Instagram DMs: store new messages, work out which
// conversations wait for us, draft a reply to each customer's latest message
// (lib/igDm/agent.ts), learn from replies the team typed in the Instagram
// app, and auto-send only the reply types an admin switched on
// (Setting "{brand}:social_dm_auto_intents") after the same checks as the
// comments agent plus a fact check against the order facts.
import { getDb } from "../db";
import type { StoreId } from "../stores";
import { getPageToken, invalidatePageToken } from "../adComments/pageToken";
import { autoReplySafetyIssue, factCheckReply } from "../adComments/classify";
import { getCatalog, productForPost, type CatalogProduct } from "../adComments/products";
import { fetchActiveAdPosts } from "../adComments/graph";
import { getSocialAutoIntents, learnFromSocialReplies, recordSocialReply, socialLearningContext } from "../adComments/learning";
import { DM_REPLY_WINDOW_MS, fetchDmConversations, sendDm, UNSUPPORTED_ATTACHMENT, ZYVOR_IG_ID } from "./graph";
import { draftDmReply, type ThreadMessage } from "./agent";

const LOOKBACK_DAYS = 14;
const MAX_DRAFTS_PER_RUN = 15;
const MAX_AUTO_PER_RUN = 10;
const MAX_AUTO_PER_CONVERSATION_DAY = 3;

export interface DmSyncResult {
  ok: boolean;
  error?: string;
  conversations: number;
  newMessages: number;
  waiting: number;
  drafted: number;
  autoSent: number;
  held: number;
  catalogError?: string;
  learnError?: string;
}

async function log(brand: StoreId, conversationId: string, action: string, actor: string, before: unknown, after: unknown, ok: boolean, error = ""): Promise<void> {
  // Shares AdCommentLog with the comments agent; DM actions are prefixed "dm-".
  await getDb(brand).adCommentLog.create({
    data: { brand, commentId: conversationId, action: `dm-${action}`, actor, before: JSON.stringify(before ?? {}), after: JSON.stringify(after ?? {}), ok, error },
  });
}

export async function threadOf(brand: StoreId, conversationId: string): Promise<ThreadMessage[]> {
  const rows = await getDb(brand).igMessage.findMany({ where: { brand, conversationId }, orderBy: { createdTime: "desc" }, take: 30 });
  return rows.reverse().map((m) => ({ fromMe: m.fromMe, text: m.text, attachments: m.attachments ? (JSON.parse(m.attachments) as { type: string }[]) : [], createdTime: m.createdTime }));
}

export function insideWindow(lastInboundAt: Date | null, now = Date.now()): boolean {
  return !!lastInboundAt && now - lastInboundAt.getTime() < DM_REPLY_WINDOW_MS;
}

export async function syncIgDms(brand: StoreId): Promise<DmSyncResult> {
  const db = getDb(brand);
  const res: DmSyncResult = { ok: true, conversations: 0, newMessages: 0, waiting: 0, drafted: 0, autoSent: 0, held: 0 };

  let pageToken: string;
  try {
    pageToken = await getPageToken();
  } catch (e) {
    return { ...res, ok: false, error: e instanceof Error ? e.message : "failed to mint page token" };
  }
  let fetched = await fetchDmConversations(pageToken, LOOKBACK_DAYS);
  if (!fetched.ok && fetched.code === 190) {
    invalidatePageToken();
    pageToken = await getPageToken(true);
    fetched = await fetchDmConversations(pageToken, LOOKBACK_DAYS);
  }
  if (!fetched.ok) return { ...res, ok: false, error: fetched.error };

  let catalog: CatalogProduct[] = [];
  try {
    catalog = await getCatalog(brand);
  } catch (e) {
    res.catalogError = e instanceof Error ? e.message : "catalog fetch failed";
  }

  // Products our running Instagram ads sell, fetched at most once per run.
  let adProductsCache: CatalogProduct[] | null = null;
  const adProductsOnce = async (): Promise<CatalogProduct[]> => {
    if (adProductsCache) return adProductsCache;
    const ads = await fetchActiveAdPosts(brand);
    if (!ads.ok) {
      res.catalogError = `active ads: ${ads.error}`;
      return (adProductsCache = []);
    }
    const ids = new Set(ads.igMedia.map((m) => productForPost(catalog, m.ads.find((a) => a.landingUrl)?.landingUrl ?? "", "")).filter(Boolean));
    return (adProductsCache = catalog.filter((p) => ids.has(p.id)));
  };

  // ── Store messages and update each conversation's state ──
  for (const c of fetched.data) {
    if (!c.customer) continue;
    res.conversations++;
    for (const m of c.messages) {
      const exists = await db.igMessage.findUnique({ where: { id: m.id }, select: { text: true, attachments: true } });
      if (exists) {
        // Messages stored before unsupported shares were kept (2026-11-07).
        if (!exists.text && !exists.attachments && m.attachments.length) {
          await db.igMessage.update({ where: { id: m.id }, data: { attachments: JSON.stringify(m.attachments) } });
        }
        continue;
      }
      await db.igMessage.create({
        data: { id: m.id, brand, conversationId: c.id, fromMe: m.fromId === ZYVOR_IG_ID, text: m.text, attachments: m.attachments.length ? JSON.stringify(m.attachments) : "", createdTime: new Date(m.createdTime) },
      });
      res.newMessages++;
    }
    const newest = c.messages[0];
    const lastInbound = c.messages.find((m) => m.fromId !== ZYVOR_IG_ID);
    const prev = await db.igConversation.findUnique({ where: { id: c.id } });
    const base = {
      igsid: c.customer.id,
      username: c.customer.username,
      lastMessageAt: new Date(newest?.createdTime ?? c.updatedTime),
      lastInboundAt: lastInbound ? new Date(lastInbound.createdTime) : prev?.lastInboundAt ?? null,
      lastInboundId: lastInbound?.id ?? prev?.lastInboundId ?? "",
      syncedAt: new Date(),
    };
    const weAnsweredLast = !!newest && newest.fromId === ZYVOR_IG_ID;
    if (!prev) {
      await db.igConversation.create({ data: { id: c.id, brand, ...base, status: weAnsweredLast || !lastInbound ? "replied" : "new" } });
      continue;
    }
    if (weAnsweredLast && prev.status === "new") {
      // The team answered in the Instagram app: that reply is a lesson too.
      const ours = c.messages.filter((m) => m.fromId === ZYVOR_IG_ID && (!lastInbound || m.createdTime > lastInbound.createdTime)).reverse().map((m) => m.text).filter(Boolean).join("\n");
      await db.igConversation.update({ where: { id: c.id }, data: { ...base, status: "replied", repliedBy: "meta" } });
      if (ours && prev.draftForId === base.lastInboundId) {
        const thread = await threadOf(brand, c.id);
        await recordSocialReply(brand, {
          channel: "dm", refId: base.lastInboundId, intent: prev.intent, language: prev.language,
          customerText: thread.filter((m) => !m.fromMe).slice(-4).map((m) => m.text).join("\n"),
          aiDraft: prev.draft, finalReply: ours, sentBy: "meta",
        });
      }
    } else if (!weAnsweredLast && lastInbound && lastInbound.id !== prev.lastInboundId) {
      // A new customer message reopens the conversation, even a dismissed one.
      await db.igConversation.update({ where: { id: c.id }, data: { ...base, status: "new" } });
    } else {
      await db.igConversation.update({ where: { id: c.id }, data: base });
    }
  }

  // ── Draft replies for conversations waiting on us (inside the 24h window:
  // older ones can only be answered in the Instagram app) ──
  const autoIntents = await getSocialAutoIntents(brand, "dm");
  const waiting = await db.igConversation.findMany({ where: { brand, status: "new" }, orderBy: { lastInboundAt: "desc" } });
  res.waiting = waiting.length;
  for (const conv of waiting) {
    if (res.drafted >= MAX_DRAFTS_PER_RUN) break;
    if (conv.draftForId === conv.lastInboundId || !insideWindow(conv.lastInboundAt)) continue;
    const thread = await threadOf(brand, conv.id);
    const lastCustomer = thread.filter((m) => !m.fromMe).slice(-3).map((m) => m.text).join("\n");
    // The product of the latest post this customer commented on (comment
    // replies send price questions to DMs).
    const commented = await db.adComment.findFirst({
      where: { brand, platform: "instagram", productId: { not: "" }, createdTime: { gte: new Date(Date.now() - 14 * 86400_000) }, OR: [{ fromId: conv.igsid }, ...(conv.username ? [{ fromName: conv.username }] : [])] },
      orderBy: { createdTime: "desc" },
      select: { productId: true },
    });
    const product = commented ? catalog.find((p) => p.id === commented.productId) ?? null : null;
    // A shared ad or post Instagram hides from us: offer what our ads sell.
    const recentCustomer = thread.filter((m) => !m.fromMe).slice(-3);
    const sharedHidden = recentCustomer.some((m) => m.attachments.some((a) => a.type === UNSUPPORTED_ATTACHMENT));
    const adProducts = sharedHidden && !product ? await adProductsOnce() : [];
    let d: Awaited<ReturnType<typeof draftDmReply>>;
    try {
      d = await draftDmReply(brand, thread, { catalog, learning: await socialLearningContext(brand, lastCustomer, "dm"), product, adProducts });
      // Several products in our ads: a person checks which one they shared.
      if (sharedHidden && !product && adProducts.length !== 1 && d.answerable) d = { ...d, answerable: false, reason: `${d.reason} [shared post not visible to us]`.trim() };
    } catch (e) {
      await log(brand, conv.id, "draft", "auto", {}, {}, false, e instanceof Error ? e.message : "draft failed");
      continue; // retried next run
    }
    res.drafted++;
    await db.igConversation.update({
      where: { id: conv.id },
      data: {
        draftForId: conv.lastInboundId,
        draft: d.reply,
        draftEn: d.replyEn,
        intent: d.intent,
        language: d.language,
        answerable: d.answerable,
        reason: d.reason,
        abusive: d.abusive,
        ordersJson: JSON.stringify(d.orders.map((o) => ({ orderName: o.orderName, verification: o.verification, placedAt: o.placedAt, items: o.items, payment: o.payment, cancelled: o.cancelledInShopify, shipment: o.shipment && { status: o.shipment.status, awb: o.shipment.awb, courier: o.shipment.courier, expectedDelivery: o.shipment.expectedDelivery, deliveredAt: o.shipment.deliveredAt, rtoDelivered: o.shipment.rtoDelivered } }))),
        // Abuse and spam get no reply; they leave the queue.
        ...(d.abusive ? { status: "dismissed" } : {}),
      },
    });
    await log(brand, conv.id, "draft", "auto", { lastMessage: lastCustomer.slice(0, 500) }, { intent: d.intent, answerable: d.answerable, abusive: d.abusive, reply: d.reply, orders: d.orders.map((o) => `${o.orderName}:${o.verification}`) }, true);

    // ── Auto-send, only for switched-on reply types ──
    if (d.abusive || !d.reply || !autoIntents.includes(d.intent) || res.autoSent >= MAX_AUTO_PER_RUN) continue;
    const english = d.replyEn || d.reply;
    const blocker =
      (!d.answerable ? "needs facts a person must check" : null) ??
      autoReplySafetyIssue(english, { prices: catalog.map((p) => p.price), allowTrackLink: true, allowTexts: [...d.allowTexts, ...catalog.map((p) => p.url)], maxLength: 600 }) ??
      (english === d.reply ? null : autoReplySafetyIssue(d.reply, { prices: catalog.map((p) => p.price), allowTrackLink: true, allowTexts: [...d.allowTexts, ...catalog.map((p) => p.url)], maxLength: 600 }));
    const sentToday = await db.igMessage.count({ where: { brand, conversationId: conv.id, fromMe: true, createdTime: { gte: new Date(Date.now() - 24 * 3600_000) } } });
    let issue = blocker ?? (sentToday >= MAX_AUTO_PER_CONVERSATION_DAY ? `already ${sentToday} replies in 24h` : null);
    if (!issue) {
      try {
        issue = await factCheckReply(lastCustomer, english, { product, catalog }, d.orderFacts);
      } catch (e) {
        issue = `fact check failed: ${e instanceof Error ? e.message : "error"}`;
      }
    }
    if (issue) {
      res.held++;
      await log(brand, conv.id, "auto-reply-held", "auto", { reply: d.reply }, { issue }, true);
      await db.igConversation.update({ where: { id: conv.id }, data: { answerable: false, reason: `${d.reason} [held: ${issue}]`.trim() } });
      continue;
    }
    const claim = await db.igConversation.updateMany({ where: { id: conv.id, status: "new", draftForId: conv.lastInboundId }, data: { status: "sending" } });
    if (claim.count !== 1) continue;
    const r = await sendDm(pageToken, conv.igsid, d.reply);
    await log(brand, conv.id, "reply", "auto", { lastMessage: lastCustomer.slice(0, 500) }, r.ok ? { reply: d.reply } : r, r.ok, r.ok ? "" : r.error);
    if (r.ok) {
      res.autoSent++;
      await db.igConversation.update({ where: { id: conv.id }, data: { status: "replied", repliedBy: "auto" } });
      if (r.data.messageId) {
        await db.igMessage.upsert({ where: { id: r.data.messageId }, update: {}, create: { id: r.data.messageId, brand, conversationId: conv.id, fromMe: true, text: d.reply, createdTime: new Date() } });
      }
    } else {
      await db.igConversation.update({ where: { id: conv.id }, data: { status: "new", reason: `${d.reason} [send failed: ${r.error}]`.trim() } });
    }
  }

  try {
    await learnFromSocialReplies(brand, "dm");
  } catch (e) {
    res.learnError = e instanceof Error ? e.message : "learning failed";
  }
  return res;
}
