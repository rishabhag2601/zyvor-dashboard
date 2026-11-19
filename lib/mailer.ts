// Platform mailer: signup verification, password reset, welcome, POC and
// go-live mails. Separate from lib/email.ts (Zyvor's own support mailbox).
//
// Provider, first one configured wins:
//   RESEND_API_KEY            Resend HTTP API (works on this droplet: no SMTP port)
//   MAILER_SMTP_HOST/PORT/USER/PASS  any SMTP relay. DigitalOcean blocks
//                             25/465/587 here, so use a relay on 2525.
//   neither, not production   the mail is logged and written to
//                             logs/mailer-outbox/ (dev and tests)
//   neither, production       throws: a signup must not "succeed" without its mail.
// MAIL_FROM is the sender, e.g. "Onboarding <hello@example.com>".
import fs from "node:fs";
import path from "node:path";
import nodemailer from "nodemailer";

export interface MailInput {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export interface MailResult {
  provider: "resend" | "smtp" | "dev-log";
  id?: string;
}

export function mailerConfigured(): boolean {
  return !!(process.env.RESEND_API_KEY || process.env.MAILER_SMTP_HOST);
}

function from(): string {
  const f = process.env.MAIL_FROM;
  if (!f && mailerConfigured()) throw new Error("MAIL_FROM is not set");
  return f ?? "Onboarding <onboarding@localhost>";
}

export async function sendMail(mail: MailInput): Promise<MailResult> {
  if (process.env.RESEND_API_KEY) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: from(), to: [mail.to], subject: mail.subject, html: mail.html, text: mail.text }),
    });
    const body = (await res.json().catch(() => ({}))) as { id?: string; message?: string };
    if (!res.ok) throw new Error(`Resend ${res.status}: ${body.message ?? "send failed"}`);
    return { provider: "resend", id: body.id };
  }

  if (process.env.MAILER_SMTP_HOST) {
    const port = Number(process.env.MAILER_SMTP_PORT ?? 2525);
    const transport = nodemailer.createTransport({
      host: process.env.MAILER_SMTP_HOST,
      port,
      secure: port === 465,
      auth: process.env.MAILER_SMTP_USER ? { user: process.env.MAILER_SMTP_USER, pass: process.env.MAILER_SMTP_PASS ?? "" } : undefined,
      connectionTimeout: 10_000,
    });
    const info = await transport.sendMail({ from: from(), to: mail.to, subject: mail.subject, html: mail.html, text: mail.text });
    return { provider: "smtp", id: info.messageId };
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("No mailer configured: set RESEND_API_KEY or MAILER_SMTP_HOST (and MAIL_FROM)");
  }
  const dir = process.env.MAILER_OUTBOX_DIR ?? path.join(process.cwd(), "logs", "mailer-outbox");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${Date.now()}-${mail.to.replace(/[^a-z0-9@.]/gi, "_")}.html`);
  fs.writeFileSync(file, `<!-- To: ${mail.to}\nSubject: ${mail.subject}\n\n${mail.text}\n-->\n${mail.html}`);
  console.log(`[mailer] dev outbox: "${mail.subject}" to ${mail.to} -> ${file}`);
  return { provider: "dev-log", id: file };
}

// Base URL for links in mails. PUBLIC_APP_URL wins; otherwise the request's
// own host (nginx sets Host and X-Forwarded-Proto).
export function appBaseUrl(headers?: Headers): string {
  const env = process.env.PUBLIC_APP_URL;
  if (env) return env.replace(/\/$/, "");
  const host = headers?.get("x-forwarded-host") ?? headers?.get("host");
  if (!host) throw new Error("PUBLIC_APP_URL is not set and the request has no Host header");
  const proto = headers?.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}
