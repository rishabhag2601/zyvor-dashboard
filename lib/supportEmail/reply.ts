// Sends an approved reply. Server-only.
//
// The message is built once (nodemailer MailComposer), sent over SMTP, then
// the exact same bytes are appended to the mailbox's Sent folder over IMAP,
// so webmail shows it in the conversation and the next sync picks it up as
// the thread's "out" mail. Threading headers (In-Reply-To / References) make
// it land in the customer's existing conversation.
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { getDb } from "../db";
import type { StoreId } from "../stores";
import { SENT, imapClient, mailboxConfig, notConfiguredMessage, smtpOptions } from "./config";
import { openActionForDraft } from "../supportAgents/cases";
import { recordSentReply } from "../supportAgents/learning";
import { isStoreLive } from "../storeStatus";

export function replySubject(subject: string): string {
  const s = subject.trim();
  return /^re:/i.test(s) ? s : `Re: ${s || "your message"}`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function quoteText(text: string): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join("\n");
}

export interface SendOutcome {
  ok: boolean;
  error?: string;
  messageId?: string;
  savedToSent?: boolean;
  sentFolderError?: string;
}

export async function sendDraft(
  brand: StoreId,
  draftId: number,
  edits: { subject: string; body: string; toAddress: string; cc: string[] },
  actor: string
): Promise<SendOutcome> {
  if (!(await isStoreLive(brand))) return { ok: false, error: "Available after your store goes live" };
  const cfg = mailboxConfig(brand);
  if (!cfg) return { ok: false, error: notConfiguredMessage(brand) };
  const db = getDb(brand);

  const draft = await db.supportEmailDraft.findUnique({ where: { id: draftId } });
  if (!draft || draft.brand !== brand) return { ok: false, error: "draft not found" };
  if (draft.status !== "pending" && draft.status !== "failed") return { ok: false, error: `draft is already ${draft.status}` };
  const email = await db.supportEmail.findUnique({ where: { id: draft.emailId } });
  if (!email) return { ok: false, error: "original email not found" };
  if (!edits.body.trim()) return { ok: false, error: "reply is empty" };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(edits.toAddress)) return { ok: false, error: `bad To address: ${edits.toAddress}` };

  // Keep the AI's text before staff edits, for learning (lib/supportAgents/learning.ts).
  if (draft.createdBy === "ai" && !draft.originalBody) await db.supportEmailDraft.update({ where: { id: draftId }, data: { originalBody: draft.body } });

  // Claim the draft first so a double click can never send twice.
  const claimed = await db.supportEmailDraft.updateMany({
    where: { id: draftId, status: { in: ["pending", "failed"] } },
    data: { status: "sending", subject: edits.subject, body: edits.body, toAddress: edits.toAddress, ccJson: JSON.stringify(edits.cc), approvedBy: actor, error: "" },
  });
  if (claimed.count !== 1) return { ok: false, error: "draft is already being sent" };

  const refs = [...(JSON.parse(email.referencesJson) as string[]), email.messageId].filter(Boolean);
  const when = email.date.toUTCString();
  const who = email.fromName ? `${email.fromName} <${email.fromAddress}>` : email.fromAddress;
  const quoted = `On ${when}, ${who} wrote:\n${quoteText(email.textBody || "")}`;
  const text = `${edits.body.trim()}\n\n${quoted}\n`;
  const html =
    `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;white-space:pre-wrap">${escapeHtml(edits.body.trim())}</div>` +
    `<br><div style="color:#555">On ${escapeHtml(when)}, ${escapeHtml(who)} wrote:</div>` +
    `<blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex;color:#555;white-space:pre-wrap">${escapeHtml(email.textBody || "")}</blockquote>`;

  const raw = await new MailComposer({
    from: { name: cfg.fromName, address: cfg.address },
    to: edits.toAddress,
    cc: edits.cc.length ? edits.cc : undefined,
    subject: edits.subject,
    text,
    html,
    inReplyTo: email.messageId || undefined,
    references: refs.length ? refs : undefined,
  })
    .compile()
    .build();
  const messageId = (raw.toString("utf8").match(/^Message-ID:\s*(<[^>]+>)/im) ?? [])[1] ?? "";

  try {
    const transport = nodemailer.createTransport(smtpOptions(cfg));
    await transport.sendMail({ envelope: { from: cfg.address, to: [edits.toAddress, ...edits.cc] }, raw });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const hint = !cfg.relay && /timeout|ETIMEDOUT|ECONNREFUSED/i.test(msg) ? ` (this server's host blocks SMTP ports; set ${brand.toUpperCase()}_SMTP_RELAY_* in .env.local)` : "";
    const error = `SMTP: ${msg}${hint}`;
    await db.supportEmailDraft.update({ where: { id: draftId }, data: { status: "failed", error } });
    return { ok: false, error };
  }

  const now = new Date();
  await db.supportEmailDraft.update({ where: { id: draftId }, data: { status: "sent", sentAt: now, sentMessageId: messageId } });
  // The reply answers this mail and every earlier open mail from the same sender.
  await db.supportEmail.updateMany({
    where: { brand, direction: "in", fromAddress: email.fromAddress, status: "new", date: { lte: email.date } },
    data: { status: "replied", repliedAt: now },
  });
  await db.supportEmail.update({ where: { id: email.id }, data: { status: "replied", repliedAt: now } });
  await openActionForDraft(brand, draftId);
  // A person's reply teaches the agents (lib/supportAgents/learning.ts). A
  // failure here must not fail a reply that already went out; the next
  // learning run backfills any sent reply without a lesson.
  if (actor.startsWith("user:")) await recordSentReply(brand, draftId, actor).catch((e) => console.error(`[support-learning] could not record draft ${draftId}:`, e));

  // The mail is out. Saving the copy to Sent is a separate step; if it
  // fails, say so — the reply still went.
  let sentFolderError: string | undefined;
  const client = imapClient(cfg);
  try {
    await client.connect();
    await client.append(SENT, raw, ["\\Seen"], now);
  } catch (e) {
    sentFolderError = e instanceof Error ? e.message : String(e);
    await db.supportEmailDraft.update({ where: { id: draftId }, data: { error: `Sent, but not saved to the Sent folder: ${sentFolderError}` } });
  } finally {
    await client.logout().catch(() => client.close());
  }
  return { ok: true, messageId, savedToSent: !sentFolderError, sentFolderError };
}
