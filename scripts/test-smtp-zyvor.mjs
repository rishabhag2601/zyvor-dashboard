#!/usr/bin/env node
// Phase 0 one-off: send a real test email via GoDaddy Professional Email SMTP
// to confirm the credentials/host/port actually work before any OTP code is
// built on top of it. Usage: node scripts/test-smtp-zyvor.mjs <to-address>

import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import nodemailer from "nodemailer";

const __dirname = dirname(fileURLToPath(import.meta.url));
const to = process.argv[2];
if (!to) {
  console.error("Usage: node scripts/test-smtp-zyvor.mjs <to-address>");
  process.exit(1);
}

const env = {};
for (const line of readFileSync(join(__dirname, "../.env.local"), "utf8").split("\n")) {
  const m = line.match(/^([^#=]+)=(.*)$/);
  if (m) env[m[1].trim()] = m[2].trim();
}

const host = env.ZYVOR_SMTP_HOST;
const user = env.ZYVOR_SMTP_USER;
const pass = env.ZYVOR_SMTP_PASS;
const configuredPort = Number(env.ZYVOR_SMTP_PORT ?? 465);

if (!host || !user || !pass) {
  console.error("Missing ZYVOR_SMTP_HOST/ZYVOR_SMTP_USER/ZYVOR_SMTP_PASS in .env.local");
  process.exit(1);
}

async function tryPort(port) {
  console.log(`\n--- Trying ${host}:${port} (${port === 465 ? "SSL" : "STARTTLS"}) ---`);
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass },
    connectionTimeout: 10_000,
    logger: false,
  });

  console.log("Verifying connection/auth...");
  await transport.verify();
  console.log("Verify OK. Sending test email...");

  const info = await transport.sendMail({
    from: `Zyvor Dashboard <${user}>`,
    to,
    subject: "Zyvor Dashboard — SMTP test",
    text: `This is a Phase 0 SMTP test from the Zyvor dashboard, sent via ${host}:${port} at ${new Date().toISOString()}.`,
    html: `<p>This is a Phase 0 SMTP test from the Zyvor dashboard, sent via <b>${host}:${port}</b> at ${new Date().toISOString()}.</p>`,
  });

  console.log("Send OK.");
  console.log("  messageId:", info.messageId);
  console.log("  response:", info.response);
  console.log("  accepted:", info.accepted);
  console.log("  rejected:", info.rejected);
  return info;
}

async function main() {
  console.log(`=== Zyvor SMTP test → ${to} ===`);
  console.log(`Configured port: ${configuredPort}`);

  try {
    await tryPort(configuredPort);
    console.log(`\nRESULT: SUCCESS on port ${configuredPort}.`);
    return;
  } catch (e) {
    console.error(`\nPort ${configuredPort} FAILED:`, e.message);
    if (e.response) console.error("  SMTP response:", e.response);
    if (e.code) console.error("  code:", e.code);
  }

  const fallbackPort = configuredPort === 465 ? 587 : 465;
  try {
    await tryPort(fallbackPort);
    console.log(`\nRESULT: SUCCESS on fallback port ${fallbackPort} (configured port ${configuredPort} failed).`);
  } catch (e) {
    console.error(`\nPort ${fallbackPort} FAILED too:`, e.message);
    if (e.response) console.error("  SMTP response:", e.response);
    if (e.code) console.error("  code:", e.code);
    console.error("\nRESULT: FAILURE on both ports. STOP — do not build OTP on this.");
    process.exit(1);
  }
}

main().catch((e) => { console.error("Unexpected error:", e); process.exit(1); });
