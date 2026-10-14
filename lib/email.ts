import nodemailer, { type Transporter } from "nodemailer";
import { mailboxConfig, smtpOptions } from "./supportEmail/config";

// Provider-agnostic email sender. Right now this wraps nodemailer + GoDaddy
// Professional Email SMTP (ZYVOR_SMTP_* env vars) — swapping to Resend/Brevo
// later means changing what buildTransport() returns, not touching any
// caller of sendEmail(). GoDaddy Professional Email caps at a few hundred
// sends/day, which is fine for OTP-login volume; never point bulk/marketing
// sends at this.
export interface SendEmailInput {
  to: string;
  subject: string;
  html: string;
  text?: string;
}

export interface SendEmailResult {
  ok: boolean;
  error?: string;
}

let cachedTransport: Transporter | null = null;
let cachedPort: number | null = null;

function buildTransport(port: number): Transporter {
  const host = process.env.ZYVOR_SMTP_HOST;
  const user = process.env.ZYVOR_SMTP_USER;
  const pass = process.env.ZYVOR_SMTP_PASS;
  if (!host || !user || !pass) {
    throw new Error("Missing ZYVOR_SMTP_HOST/ZYVOR_SMTP_USER/ZYVOR_SMTP_PASS env vars");
  }
  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465, // 465 = implicit SSL, 587 = STARTTLS (secure: false, upgraded via STARTTLS)
    auth: { user, pass },
    connectionTimeout: 10_000,
  });
}

// Tries the configured port first (default 465/SSL per GoDaddy's docs), then
// falls back to 587/STARTTLS if the connection itself fails — a real auth
// rejection (bad password) is NOT retried on the other port, only transport-
// level failures are, since retrying an auth failure on another port can't
// fix it and would just double the error noise.
export async function getWorkingTransport(): Promise<Transporter> {
  if (cachedTransport && cachedPort) return cachedTransport;

  // A relay (ZYVOR_SMTP_RELAY_*, see lib/supportEmail/config.ts) replaces
  // GoDaddy SMTP, which DigitalOcean's SMTP port block makes unreachable.
  const cfg = mailboxConfig("zyvor");
  if (cfg?.relay) {
    const t = nodemailer.createTransport(smtpOptions(cfg));
    await t.verify();
    cachedTransport = t;
    cachedPort = cfg.relay.port;
    return t;
  }

  const configuredPort = Number(process.env.ZYVOR_SMTP_PORT ?? 465);
  const fallbackPort = configuredPort === 465 ? 587 : 465;

  try {
    const t = buildTransport(configuredPort);
    await t.verify();
    cachedTransport = t;
    cachedPort = configuredPort;
    return t;
  } catch (primaryErr) {
    try {
      const t = buildTransport(fallbackPort);
      await t.verify();
      cachedTransport = t;
      cachedPort = fallbackPort;
      return t;
    } catch {
      throw primaryErr; // report the primary (configured) port's error, it's the one that matters
    }
  }
}

export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  try {
    const transport = await getWorkingTransport();
    const from = process.env.ZYVOR_SMTP_USER;
    await transport.sendMail({
      from: `Zyvor Dashboard <${from}>`,
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text ?? input.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
