// Mailbox settings for Customer Support → Email. Server-only.
//
// Credentials are {BRAND}_SMTP_USER / {BRAND}_SMTP_PASS (the same mailbox
// login the OTP mails already use), plus {BRAND}_SMTP_HOST/PORT for sending
// and {BRAND}_IMAP_HOST/PORT for reading. Zyvor = support@zyvor.fashion on
// GoDaddy Professional Email (imap.secureserver.net / smtpout.secureserver.net).
// A brand without all of these is "not configured" — the UI says so instead of
// showing an empty inbox.
import { ImapFlow } from "imapflow";
import type { StoreId } from "../stores";

export interface MailboxConfig {
  brand: StoreId;
  address: string;
  password: string;
  imapHost: string;
  imapPort: number;
  smtpHost: string;
  smtpPort: number;
  fromName: string;
}

const FROM_NAMES: Partial<Record<StoreId, string>> = { zyvor: "Zyvor Support" };

// IMAP folders we sync. INBOX is customer mail; Sent is every reply that
// left this mailbox (from here or from webmail), used for threads and to mark
// mail as already answered.
export const INBOX = "INBOX";
export const SENT = "Sent";

export function mailboxConfig(brand: StoreId): MailboxConfig | null {
  const p = brand.toUpperCase();
  const address = process.env[`${p}_SMTP_USER`];
  const password = process.env[`${p}_SMTP_PASS`];
  const imapHost = process.env[`${p}_IMAP_HOST`];
  const smtpHost = process.env[`${p}_SMTP_HOST`];
  if (!address || !password || !imapHost || !smtpHost) return null;
  return {
    brand,
    address,
    password,
    imapHost,
    imapPort: Number(process.env[`${p}_IMAP_PORT`] ?? 993),
    smtpHost,
    smtpPort: Number(process.env[`${p}_SMTP_PORT`] ?? 465),
    fromName: FROM_NAMES[brand] ?? "Support",
  };
}

export function notConfiguredMessage(brand: StoreId): string {
  const p = brand.toUpperCase();
  return `Email is not set up for this brand. Needs ${p}_SMTP_USER, ${p}_SMTP_PASS, ${p}_SMTP_HOST and ${p}_IMAP_HOST in .env.local.`;
}

export function imapClient(cfg: MailboxConfig): ImapFlow {
  return new ImapFlow({
    host: cfg.imapHost,
    port: cfg.imapPort,
    secure: cfg.imapPort === 993,
    auth: { user: cfg.address, pass: cfg.password },
    logger: false,
    socketTimeout: 60_000,
  });
}
