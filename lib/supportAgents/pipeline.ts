import { getDb, mainDb } from "../db";
import type { StoreId } from "../stores";
import { trackAgentRun } from "../aiAgents/pulse";
import { rulesCategory, trimQuoted } from "../supportEmail/draft";
import { replySubject, sendDraft } from "../supportEmail/reply";
import { lookupOrders, type LookupResult, type OrderRecord } from "./lookup";
import { getPolicies, policyBlock } from "./policy";
import { inspectImages, type VisionReport } from "./vision";
import { verifyReply, type VerifyResult } from "./verify";
import { writeReply, type WriterResult } from "./writer";
import { getAutoIntents, learningContext } from "./learning";

// The support agents (2026-10-18, owner spec), run on each new customer mail:
//   1. Order Desk (lookup.ts) finds the order in the DB by order number,
//      email, phone, name or AWB, and grades how sure the match is;
//   2. Image Inspector (vision.ts) compares any customer photos with the
//      product's own Shopify photos;
//   3. Reply Writer (writer.ts) decides under the live store policy and
//      writes the reply;
//   4. the verifier (verify.ts, plain code) re-checks facts and policy.
// A verified reply is sent at once (owner: auto-send everything that passes,
// switch Setting("{brand}:support_auto_send_all")). Anything else stays a
// draft for staff. Every run is a SupportCase row; an accepted return /
// exchange / refund / replacement opens an Action Pending item once sent.

export const AUTO_SEND_ALL_KEY = (brand: StoreId) => `${brand}:support_auto_send_all`;
const STATUS_ONLY_KEY = (brand: StoreId) => `${brand}:support_auto_send_status`;
const AUTO_SEND_MAX_AGE_MS = 24 * 3600_000;
const AUTO_PER_ADDRESS = 3; // auto replies per customer per 24h, so two bots can never loop
const AUTO_ACTOR = "auto";
const AGENT_BRANDS: StoreId[] = ["zyvor"];
// Which kinds of mail may be sent without a person is the owner's choice per
// intent, in Customer Support → Agent Learning (learning.ts getAutoIntents).
// Default: questions the policy and the order facts fully answer. Product,
// coupon, cancellation and address questions start off held (dry run
// 2026-10-18: a coupon question got invented checkout advice) until the
// agents have learned them from the team's replies.

export function supportAgentsEnabled(brand: StoreId): boolean {
  return AGENT_BRANDS.includes(brand);
}

export interface AgentOutcome {
  ok: boolean;
  error?: string;
  category?: string;
  drafted?: boolean;
  draftId?: number;
  caseId?: number;
  autoSent?: boolean;
  sendError?: string;
}

// Same shape the inbox has always shown under a draft (EmailInbox.tsx OrderFact).
function legacyOrderFacts(orders: OrderRecord[], fromAddress: string) {
  return orders.map((o) => ({
    orderName: o.orderName,
    matchedBy: o.signals.join(" + "),
    senderEmailMatches: o.signals.includes("sender_email"),
    verification: o.verification,
    placedAt: o.placedAt,
    customerName: o.verification === "strong" ? o.customerName : "",
    items: o.items.map((i) => (i.quantity > 1 ? `${i.title} x${i.quantity}` : i.title)),
    totalPrice: o.totalPrice,
    payment: o.payment,
    cancelledInShopify: o.cancelledInShopify,
    shipment: o.shipment ? { status: o.shipment.status, awb: o.shipment.awb, courier: o.shipment.courier, codAmount: o.shipment.codAmount, expectedDelivery: o.shipment.expectedDelivery, deliveredAt: o.shipment.deliveredAt, daysSinceDelivery: o.shipment.daysSinceDelivery } : null,
    fromAddress,
  }));
}

async function autoSendMode(brand: StoreId): Promise<"all" | "status" | "off"> {
  const rows = await mainDb.setting.findMany({ where: { key: { in: [AUTO_SEND_ALL_KEY(brand), STATUS_ONLY_KEY(brand)] } } });
  if (rows.find((r) => r.key === AUTO_SEND_ALL_KEY(brand))?.value === "true") return "all";
  if (rows.find((r) => r.key === STATUS_ONLY_KEY(brand))?.value === "true") return "status";
  return "off";
}

// opts.draft: write a reply (false = classify only, e.g. old mail).
// opts.force: staff pressed "Draft with AI" / "New AI draft": re-run even if
// classified, never auto-send. opts.instruction: staff guidance for the draft.
export async function runSupportAgents(brand: StoreId, emailId: number, opts: { draft: boolean; force?: boolean; instruction?: string }): Promise<AgentOutcome> {
  const db = getDb(brand);
  const m = await db.supportEmail.findUnique({ where: { id: emailId } });
  if (!m || m.brand !== brand || m.direction !== "in") return { ok: false, error: "email not found" };

  const headers = JSON.parse(m.headersJson) as { key: string; value: string }[];
  if (!opts.force) {
    const rule = rulesCategory(m.fromAddress, headers);
    if (rule) {
      await db.supportEmail.update({ where: { id: m.id }, data: { category: rule.category, categoryReason: rule.reason } });
      return { ok: true, category: rule.category, drafted: false };
    }
  }

  // Only the newest mail from a customer gets an automatic reply; it sees
  // the earlier ones as history.
  let wantDraft = opts.draft;
  if (wantDraft && !opts.force) {
    const newer = await db.supportEmail.count({ where: { brand, direction: "in", fromAddress: m.fromAddress, date: { gt: m.date } } });
    if (newer > 0) wantDraft = false;
  }

  const text = trimQuoted(m.textBody);
  const attachments = (JSON.parse(m.attachmentsJson) as unknown[]).length;

  // 1. Order Desk
  let lookup: LookupResult;
  try {
    lookup = await trackAgentRun("order-desk", `Looking up the order for "${m.subject.slice(0, 60)}"`, () => lookupOrders(brand, { fromAddress: m.fromAddress, fromName: m.fromName, subject: m.subject, text, asOf: m.date }), (r) => ({
      ok: true,
      summary: r.orders.length ? `Found ${r.orders.map((o) => `${o.orderName} (${o.verification})`).join(", ")}` : "No matching order",
    }));
  } catch (err) {
    return { ok: false, error: `Order Desk: ${err instanceof Error ? err.message : String(err)}` };
  }
  const best = lookup.orders.find((o) => o.verification !== "weak") ?? null;

  // 2. Image Inspector: only when there is an order to compare against, so a
  // mail we cannot place yet costs no vision call.
  let vision: VisionReport | null = null;
  const recentWithFiles = await db.supportEmail.count({ where: { brand, direction: "in", fromAddress: m.fromAddress, attachmentsJson: { not: "[]" }, date: { lte: m.date, gte: new Date(m.date.getTime() - 14 * 86_400_000) } } });
  if (wantDraft && recentWithFiles > 0 && best) {
    vision = await trackAgentRun("image-inspector", `Inspecting photos for ${best.orderName}`, () => inspectImages(brand, { id: m.id, fromAddress: m.fromAddress, date: m.date }, best), (v) => ({
      ok: !v.error,
      summary: v.error ? `Inspection failed: ${v.error}` : v.ran ? `${best.orderName}: ${v.condition}, damage ${v.damageKind}, match ${v.matchesOrderedProduct} (${Math.round((v.confidence ?? 0) * 100)}%)` : "No inspectable photos",
    }));
  }

  // 3. Reply Writer
  const thread = await db.supportEmail.findMany({
    where: { brand, id: { not: m.id }, date: { lte: m.date }, OR: [...(m.threadId ? [{ threadId: m.threadId }] : []), { direction: "in", fromAddress: m.fromAddress }, { direction: "out", toJson: { contains: `"${m.fromAddress}"` } }] },
    orderBy: { date: "desc" },
    take: 8,
    select: { direction: true, fromAddress: true, date: true, textBody: true },
  });
  const threadText = thread
    .reverse()
    .map((t) => `[${t.date.toISOString().slice(0, 16).replace("T", " ")}] ${t.direction === "out" ? "US" : `CUSTOMER <${t.fromAddress}>`}:\n${trimQuoted(t.textBody).slice(0, 1500)}`)
    .join("\n\n");
  const earlier = await db.supportCase.findMany({ where: { brand, customerEmail: m.fromAddress, emailId: { not: m.id } }, orderBy: { createdAt: "desc" }, take: 5 });
  const previousCases = earlier.map((c) => `${c.createdAt.toISOString().slice(0, 10)} ${c.orderName || "(no order)"} ${c.intent} → ${c.decision}${c.actionType ? ` ${c.actionType}` : ""}: ${c.summary}`).join("\n");

  let policy: string;
  try {
    policy = policyBlock(await getPolicies(brand));
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }

  const learned = await learningContext(brand, `${m.subject}\n${text}`);

  let w: WriterResult;
  try {
    w = await trackAgentRun("reply-writer", `Writing a reply${best ? ` about ${best.orderName}` : ""}`, () => writeReply({
      policy,
      email: { fromName: m.fromName, fromAddress: m.fromAddress, subject: m.subject, date: m.date, text, attachments },
      thread: threadText,
      lookup,
      vision,
      previousCases,
      learned,
      instruction: opts.instruction,
    }), (r) => ({ ok: true, summary: `${r.category === "CUSTOMER" ? `${r.intent} → ${r.decision}` : r.category}${r.orderName ? ` (${r.orderName})` : ""}` }));
  } catch (err) {
    return { ok: false, error: `Reply Writer: ${err instanceof Error ? err.message : String(err)}` };
  }

  const matched = [...new Set([...lookup.orders.filter((o) => o.verification !== "weak").map((o) => o.orderName), ...(w.orderName && lookup.orders.some((o) => o.orderName === w.orderName) ? [w.orderName] : [])])];
  await db.supportEmail.update({ where: { id: m.id }, data: { category: w.category, categoryReason: w.reason, matchedOrdersJson: JSON.stringify(matched) } });
  if (!wantDraft || w.category !== "CUSTOMER" || !w.draft) return { ok: true, category: w.category, drafted: false };

  // 4. Verifier
  const customerWords = [m.subject, text, ...thread.filter((t) => t.direction === "in").map((t) => trimQuoted(t.textBody))].join("\n");
  const verify: VerifyResult = verifyReply(w, lookup, vision, customerWords);

  const senderMails = await db.supportEmail.findMany({ where: { brand, direction: "in", fromAddress: m.fromAddress }, select: { id: true } });
  await db.supportEmailDraft.updateMany({ where: { brand, emailId: { in: senderMails.map((x) => x.id) }, status: "pending" }, data: { status: "superseded" } });
  const replyTo = (JSON.parse(m.replyToJson) as { address: string }[])[0]?.address || m.fromAddress;
  const agentsContext = { intent: w.intent, decision: w.decision, actionType: w.actionType, fee: w.fee, policyClause: w.policyClause, confidence: w.confidence, summary: w.summary, verify, vision };
  const draft = await db.supportEmailDraft.create({
    data: {
      brand,
      emailId: m.id,
      toAddress: replyTo,
      subject: replySubject(m.subject),
      body: w.draft,
      originalBody: w.draft,
      model: process.env.SUPPORT_AGENT_MODEL || "gpt-4o",
      contextJson: JSON.stringify({
        orders: legacyOrderFacts(lookup.orders, m.fromAddress),
        instruction: opts.instruction ?? "",
        agents: agentsContext,
      }),
    },
  });
  const order = lookup.orders.find((o) => o.orderName === w.orderName) ?? best;
  const kase = await db.supportCase.create({
    data: {
      brand,
      emailId: m.id,
      draftId: draft.id,
      customerEmail: m.fromAddress,
      orderName: order?.orderName ?? "",
      intent: w.intent,
      decision: w.decision,
      actionType: w.decision === "accepted" ? w.actionType : "",
      fee: w.fee,
      policyClause: w.policyClause,
      summary: w.summary,
      confidence: w.confidence,
      lookupJson: JSON.stringify(lookup),
      visionJson: JSON.stringify(vision ?? {}),
      verifyJson: JSON.stringify(verify),
      held: true,
    },
  });

  // Send on its own only when everything checks out.
  if (opts.force || opts.instruction) return { ok: true, category: w.category, drafted: true, draftId: draft.id, caseId: kase.id };
  const mode = await autoSendMode(brand);
  const holdReasons = [...verify.problems];
  if (mode === "off") holdReasons.push("auto-send is switched off");
  if (mode === "status" && !(w.intent === "order_status" && w.decision === "info")) holdReasons.push("auto-send is on for order status only");
  if (!(await getAutoIntents(brand)).includes(w.intent)) holdReasons.push(`auto-send is off for "${w.intent.replace(/_/g, " ")}" mails (Agent Learning tab)`);
  if (Date.now() - m.date.getTime() > AUTO_SEND_MAX_AGE_MS) holdReasons.push("mail is over 24 hours old");
  if (/@zyvor\.fashion$/i.test(replyTo)) holdReasons.push("reply would go to our own mailbox");
  const recentAuto = await db.supportEmailDraft.count({ where: { brand, approvedBy: AUTO_ACTOR, toAddress: replyTo, status: { in: ["sending", "sent"] }, updatedAt: { gt: new Date(Date.now() - 24 * 3600_000) } } });
  if (recentAuto >= AUTO_PER_ADDRESS) holdReasons.push(`already ${recentAuto} automatic replies to this customer today`);
  if (holdReasons.length) {
    await db.supportCase.update({ where: { id: kase.id }, data: { verifyJson: JSON.stringify({ ...verify, holdReasons }) } });
    const ctx = JSON.parse(draft.contextJson);
    await db.supportEmailDraft.update({ where: { id: draft.id }, data: { contextJson: JSON.stringify({ ...ctx, agents: { ...agentsContext, holdReasons } }) } });
    return { ok: true, category: w.category, drafted: true, draftId: draft.id, caseId: kase.id };
  }

  const sent = await sendDraft(brand, draft.id, { subject: draft.subject, body: draft.body, toAddress: draft.toAddress, cc: [] }, AUTO_ACTOR);
  if (!sent.ok) {
    await db.supportCase.update({ where: { id: kase.id }, data: { verifyJson: JSON.stringify({ ...verify, holdReasons: [`send failed: ${sent.error}`] }) } });
    return { ok: true, category: w.category, drafted: true, draftId: draft.id, caseId: kase.id, autoSent: false, sendError: sent.error };
  }
  await db.supportCase.update({ where: { id: kase.id }, data: { held: false, sentAuto: true } });
  return { ok: true, category: w.category, drafted: true, draftId: draft.id, caseId: kase.id, autoSent: true };
}
