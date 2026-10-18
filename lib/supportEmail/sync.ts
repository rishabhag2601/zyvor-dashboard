// IMAP -> SupportEmail. Server-only. Runs from the cron trigger
// (/api/internal/support-email-sync) and the page's "Sync now" button.
//
// Read-only on the mailbox: messages are fetched with BODY.PEEK (imapflow's
// `source: true`), so nothing is marked read, moved or deleted in webmail.
// Each folder resumes from the highest UID already stored for its current
// UIDVALIDITY; if the server ever resets UIDVALIDITY, the folder is read again
// from scratch and the (brand, mailbox, uidValidity, uid) key keeps it unique.
import { getDb, mainDb } from "../db";
import type { StoreId } from "../stores";
import { INBOX, SENT, imapClient, mailboxConfig, notConfiguredMessage } from "./config";
import { customerSender, parseRaw } from "./parse";
import { classifyAndDraft } from "./draft";
import { runSupportAgents, supportAgentsEnabled } from "../supportAgents/pipeline";
import { sendDraft } from "./reply";

// First sync of a folder only goes this far back. INBOX had 121 mails (all
// from Sept 2026) when this shipped, so this covers everything there.
const FIRST_SYNC_DAYS = 120;
// Per-run cap on AI classify+draft calls; the rest wait for the next run.
const DRAFTS_PER_RUN = 15;
// Mail older than this is classified but never auto-drafted (staff can still
// press "Draft reply" on it).
const AUTO_DRAFT_MAX_AGE_DAYS = 14;
// Pure order-status replies (see autoSendEligible in draft.ts) are sent
// without a person, only for mail this fresh, at most one per sender per
// window, and only while Setting "{brand}:support_auto_send_status" (mainDb)
// is "true". Every other draft still waits for Approve & Send.
const AUTO_SEND_MAX_AGE_MS = 24 * 3600_000;
const AUTO_SEND_PER_SENDER_WINDOW_MS = 24 * 3600_000;
export const AUTO_SEND_ACTOR = "auto";

async function autoSendEnabled(brand: StoreId): Promise<boolean> {
  const row = await mainDb.setting.findUnique({ where: { key: `${brand}:support_auto_send_status` } });
  return row?.value === "true";
}

export interface SyncResult {
  ok: boolean;
  error?: string;
  fetched: Record<string, number>;
  markedReplied: number;
  classified: number;
  drafted: number;
  autoSent: number;
  draftErrors: string[];
}

let running: Promise<SyncResult> | null = null;

export function syncMailbox(brand: StoreId): Promise<SyncResult> {
  // One sync at a time per process: a cron tick and a button press share it.
  if (running) return running;
  running = doSync(brand).finally(() => {
    running = null;
  });
  return running;
}


async function syncFolder(client: ReturnType<typeof imapClient>, brand: StoreId, mailbox: string, direction: "in" | "out"): Promise<number> {
  const db = getDb(brand);
  const lock = await client.getMailboxLock(mailbox, { readOnly: true });
  let inserted = 0;
  try {
    const mb = client.mailbox;
    if (!mb) throw new Error(`could not open ${mailbox}`);
    const uidValidity = String(mb.uidValidity);
    const last = await db.supportEmail.findFirst({
      where: { brand, mailbox, uidValidity },
      orderBy: { uid: "desc" },
      select: { uid: true },
    });

    let uids: number[];
    if (last) {
      const found = await client.search({ uid: `${last.uid + 1}:*` }, { uid: true });
      uids = (found || []).filter((u) => u > last.uid);
    } else {
      const since = new Date(Date.now() - FIRST_SYNC_DAYS * 86400_000);
      uids = (await client.search({ since }, { uid: true })) || [];
    }
    if (!uids.length) return 0;

    for await (const msg of client.fetch(uids, { uid: true, source: true, internalDate: true, size: true }, { uid: true })) {
      if (!msg.source) continue;
      const { parsed } = await parseRaw(msg.source);
      const internal = msg.internalDate instanceof Date ? msg.internalDate : msg.internalDate ? new Date(msg.internalDate) : null;
      const date = parsed.date ?? internal ?? new Date();
      const sender = direction === "in" ? customerSender(parsed.from, parsed.replyTo, parsed.text) : parsed.from;
      const row = await db.supportEmail.upsert({
        where: { brand_mailbox_uidValidity_uid: { brand, mailbox, uidValidity, uid: msg.uid } },
        update: {},
        create: {
          brand,
          mailbox,
          uidValidity,
          uid: msg.uid,
          direction,
          messageId: parsed.messageId,
          inReplyTo: parsed.inReplyTo,
          referencesJson: JSON.stringify(parsed.references),
          threadId: parsed.threadId,
          fromAddress: sender?.address ?? "",
          fromName: sender?.name ?? "",
          toJson: JSON.stringify(parsed.to),
          ccJson: JSON.stringify(parsed.cc),
          bccJson: JSON.stringify(parsed.bcc),
          replyToJson: JSON.stringify(parsed.replyTo),
          deliveredTo: parsed.deliveredTo,
          subject: parsed.subject,
          date,
          textBody: parsed.text,
          htmlBody: parsed.html,
          headersJson: JSON.stringify(parsed.headers),
          attachmentsJson: JSON.stringify(parsed.attachments),
          size: msg.size ?? msg.source.length,
          // Sent mail has no inbox workflow.
          status: direction === "out" ? "replied" : "new",
          category: direction === "out" ? "OUTGOING" : "",
        },
      });
      await db.supportEmailRaw.upsert({
        where: { emailId: row.id },
        update: {},
        create: { emailId: row.id, raw: new Uint8Array(msg.source) },
      });
      inserted++;
    }
  } finally {
    lock.release();
  }
  return inserted;
}

// Inbound mail that one of our Sent mails answers (In-Reply-To or References)
// counts as replied, whoever sent the reply.
async function markRepliedFromSent(brand: StoreId): Promise<number> {
  const db = getDb(brand);
  const open = await db.supportEmail.findMany({
    where: { brand, direction: "in", status: "new", messageId: { not: "" } },
    select: { id: true, messageId: true },
  });
  if (!open.length) return 0;
  const sent = await db.supportEmail.findMany({
    where: { brand, direction: "out" },
    select: { inReplyTo: true, referencesJson: true, date: true },
  });
  const answered = new Map<string, Date>();
  for (const s of sent) {
    const ids = [s.inReplyTo, ...(JSON.parse(s.referencesJson) as string[])].filter(Boolean);
    for (const id of ids) {
      const prev = answered.get(id);
      if (!prev || prev < s.date) answered.set(id, s.date);
    }
  }
  let n = 0;
  for (const m of open) {
    const at = answered.get(m.messageId);
    if (!at) continue;
    await db.supportEmail.update({ where: { id: m.id }, data: { status: "replied", repliedAt: at } });
    await db.supportEmailDraft.updateMany({ where: { brand, emailId: m.id, status: "pending" }, data: { status: "superseded" } });
    n++;
  }
  return n;
}

async function doSync(brand: StoreId): Promise<SyncResult> {
  const result: SyncResult = { ok: false, fetched: {}, markedReplied: 0, classified: 0, drafted: 0, autoSent: 0, draftErrors: [] };
  const cfg = mailboxConfig(brand);
  if (!cfg) return { ...result, error: notConfiguredMessage(brand) };

  const client = imapClient(cfg);
  try {
    await client.connect();
    result.fetched[INBOX] = await syncFolder(client, brand, INBOX, "in");
    result.fetched[SENT] = await syncFolder(client, brand, SENT, "out");
  } catch (e) {
    return { ...result, error: `IMAP: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    await client.logout().catch(() => client.close());
  }

  result.markedReplied = await markRepliedFromSent(brand);

  // Classify (and, for recent customer mail, draft) whatever is still
  // unclassified. A failed call leaves category "" so the next run retries it.
  const db = getDb(brand);
  const pending = await db.supportEmail.findMany({
    where: { brand, direction: "in", category: "" },
    orderBy: { date: "desc" },
    take: DRAFTS_PER_RUN,
  });
  const autoSendOn = pending.length > 0 && (await autoSendEnabled(brand));
  for (const m of pending) {
    const recent = Date.now() - m.date.getTime() < AUTO_DRAFT_MAX_AGE_DAYS * 86400_000;
    // Brands with the support agents (lib/supportAgents/pipeline.ts): order
    // lookup, photo check, policy decision and verified auto-send in one go.
    if (supportAgentsEnabled(brand)) {
      const a = await runSupportAgents(brand, m.id, { draft: recent && m.status === "new" });
      if (!a.ok) { result.draftErrors.push(`#${m.id}: ${a.error}`); continue; }
      result.classified++;
      if (a.drafted) result.drafted++;
      if (a.autoSent) result.autoSent++;
      if (a.sendError) result.draftErrors.push(`#${m.id}: auto-send failed: ${a.sendError}`);
      continue;
    }
    const r = await classifyAndDraft(brand, m.id, { draft: recent && m.status === "new" });
    if (r.ok) {
      result.classified++;
      if (r.drafted) result.drafted++;
      if (autoSendOn && r.autoSendEligible && r.draftId && Date.now() - m.date.getTime() < AUTO_SEND_MAX_AGE_MS) {
        const d = await db.supportEmailDraft.findUnique({ where: { id: r.draftId } });
        const recentAuto = d
          ? await db.supportEmailDraft.count({
              where: { brand, approvedBy: AUTO_SEND_ACTOR, toAddress: d.toAddress, status: { in: ["sending", "sent"] }, updatedAt: { gt: new Date(Date.now() - AUTO_SEND_PER_SENDER_WINDOW_MS) } },
            })
          : 1;
        if (d && recentAuto === 0) {
          const sent = await sendDraft(brand, d.id, { subject: d.subject, body: d.body, toAddress: d.toAddress, cc: [] }, AUTO_SEND_ACTOR);
          if (sent.ok) result.autoSent++;
          else result.draftErrors.push(`#${m.id}: auto-send failed: ${sent.error}`);
        }
      }
    } else {
      result.draftErrors.push(`#${m.id}: ${r.error}`);
    }
  }

  result.ok = true;
  return result;
}
