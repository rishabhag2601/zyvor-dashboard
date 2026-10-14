// Mailbox settings for Customer Support → Email. Server-only.
//
// Credentials are {BRAND}_SMTP_USER / {BRAND}_SMTP_PASS (the same mailbox
// login the OTP mails already use), plus {BRAND}_SMTP_HOST/PORT for sending
// and {BRAND}_IMAP_HOST/PORT for reading. Zyvor = support@zyvor.fashion on
// GoDaddy Professional Email (imap.secureserver.net / smtpout.secureserver.net).
// A brand without all of these is "not configured" — the UI says so instead of
// showing an empty inbox.
//
// DigitalOcean blocks outbound SMTP ports (25/465/587) on this droplet, so
// GoDaddy SMTP can't be reached from here. Optional {BRAND}_SMTP_RELAY_HOST /
// _PORT (default 2525) / _USER / _PASS send through a relay (Brevo, SendGrid…)
// instead; mail still goes out From the mailbox address.
import { ImapFlow } from "imapflow";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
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
  relay: { host: string; port: number; user: string; pass: string } | null;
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
    relay: relayConfig(brand),
  };
}

function relayConfig(brand: StoreId): MailboxConfig["relay"] {
  const p = brand.toUpperCase();
  const host = process.env[`${p}_SMTP_RELAY_HOST`];
  if (!host) return null;
  const user = process.env[`${p}_SMTP_RELAY_USER`];
  const pass = process.env[`${p}_SMTP_RELAY_PASS`];
  if (!user || !pass) throw new Error(`${p}_SMTP_RELAY_HOST is set but ${p}_SMTP_RELAY_USER / ${p}_SMTP_RELAY_PASS are missing`);
  return { host, port: Number(process.env[`${p}_SMTP_RELAY_PORT`] ?? 2525), user, pass };
}

// SMTP settings for sending: the relay when one is configured, else the mailbox's own SMTP.
export function smtpOptions(cfg: MailboxConfig): SMTPTransport.Options {
  if (cfg.relay) {
    const { host, port, user, pass } = cfg.relay;
    return { host, port, secure: port === 465, requireTLS: port !== 465, auth: { user, pass }, connectionTimeout: 15_000 };
  }
  return {
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpPort === 465,
    auth: { user: cfg.address, pass: cfg.password },
    connectionTimeout: 15_000,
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
