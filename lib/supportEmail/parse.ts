// Raw RFC822 source -> the fields we store on SupportEmail. Server-only.
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";

export interface Addr {
  address: string;
  name: string;
}

function addrList(v: AddressObject | AddressObject[] | undefined): Addr[] {
  if (!v) return [];
  const objs = Array.isArray(v) ? v : [v];
  const out: Addr[] = [];
  for (const o of objs) {
    for (const a of o.value ?? []) {
      // A group ("undisclosed-recipients:;") nests its members.
      if (a.group) for (const g of a.group) out.push({ address: (g.address ?? "").toLowerCase(), name: g.name ?? "" });
      else out.push({ address: (a.address ?? "").toLowerCase(), name: a.name ?? "" });
    }
  }
  return out;
}

// Shopify's contact form mails come from mailer@shopify.com with the customer
// in Reply-To. The customer is stored as the sender, so the inbox, drafts and
// replies group per customer instead of one shared "Shopify" conversation.
const FORM_RELAY_RE = /^mailer@shopify\.com$/i;

export function customerSender(from: Addr | null, replyTo: Addr[], text: string): Addr | null {
  if (!from || !FORM_RELAY_RE.test(from.address) || !replyTo[0]?.address) return from;
  const formName = text.match(/^Name:[ \t]*\r?\n[ \t]*(\S.*)$/m)?.[1]?.trim() ?? "";
  return { address: replyTo[0].address, name: replyTo[0].name || formName };
}

function headerText(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.map(headerText).join(", ");
  if (typeof v === "object") {
    const o = v as { text?: string; value?: unknown; params?: Record<string, string> };
    if (typeof o.text === "string") return o.text;
    if (typeof o.value === "string") {
      const params = o.params ? Object.entries(o.params).map(([k, val]) => `; ${k}=${val}`).join("") : "";
      return o.value + params;
    }
  }
  return String(v);
}

export interface ParsedEmail {
  messageId: string;
  inReplyTo: string;
  references: string[];
  threadId: string;
  from: Addr | null;
  to: Addr[];
  cc: Addr[];
  bcc: Addr[];
  replyTo: Addr[];
  deliveredTo: string;
  subject: string;
  date: Date | null;
  text: string;
  html: string;
  headers: { key: string; value: string }[];
  attachments: { index: number; filename: string; contentType: string; size: number; contentId: string; inline: boolean }[];
}

export async function parseRaw(raw: Buffer): Promise<{ parsed: ParsedEmail; mail: ParsedMail }> {
  const mail = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true });
  const references = Array.isArray(mail.references) ? mail.references : mail.references ? [mail.references] : [];
  const messageId = mail.messageId ?? "";
  const inReplyTo = (mail.inReplyTo ?? "").trim();
  const from = addrList(mail.from)[0] ?? null;
  const headers = (mail.headerLines ?? []).map((h) => {
    const i = h.line.indexOf(":");
    return { key: i > 0 ? h.line.slice(0, i) : h.key, value: (i > 0 ? h.line.slice(i + 1) : h.line).replace(/\r?\n[ \t]+/g, " ").trim() };
  });
  const deliveredTo = headerText(mail.headers.get("delivered-to")) || headerText(mail.headers.get("x-original-to"));
  return {
    mail,
    parsed: {
      messageId,
      inReplyTo,
      references,
      threadId: references[0] || inReplyTo || messageId,
      from,
      to: addrList(mail.to),
      cc: addrList(mail.cc),
      bcc: addrList(mail.bcc),
      replyTo: addrList(mail.replyTo),
      deliveredTo,
      subject: mail.subject ?? "",
      date: mail.date ?? null,
      text: mail.text ?? "",
      html: typeof mail.html === "string" ? mail.html : "",
      headers,
      attachments: mail.attachments.map((a, index) => ({
        index,
        filename: a.filename ?? `attachment-${index + 1}`,
        contentType: a.contentType,
        size: a.size,
        contentId: (a.contentId ?? a.cid ?? "").replace(/^<|>$/g, ""),
        inline: a.contentDisposition === "inline",
      })),
    },
  };
}
