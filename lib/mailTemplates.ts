// Plain, inline-styled mails (most clients ignore <style>). Every template
// returns subject, html and text. Values are escaped.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Absolute URL: mail clients can't resolve relative paths. Served by the
// static shipmantra.in site (and by the app's public/brand as a fallback).
const LOGO_URL = "https://shipmantra.in/brand/shipmantra-logo-dark@2x.png";

function layout(title: string, body: string): string {
  return `<!doctype html><html><body style="margin:0;background:#eef0f3;font-family:Inter,Arial,sans-serif;color:#15171b">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:32px 12px"><tr><td align="center">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dde0e5;border-radius:14px;overflow:hidden">
<tr><td style="background:#17191D;padding:18px 32px"><img src="${LOGO_URL}" width="160" alt="ShipMantra" style="display:block;border:0;width:160px;height:auto"></td></tr>
<tr><td style="padding:28px 32px 8px;font-size:20px;font-weight:800">${esc(title)}</td></tr>
<tr><td style="padding:8px 32px 28px;font-size:14px;line-height:1.6;color:#3f4550">${body}</td></tr>
</table></td></tr></table></body></html>`;
}

function button(href: string, label: string): string {
  return `<p style="margin:22px 0"><a href="${esc(href)}" style="display:inline-block;background:#1c1f24;color:#ffffff;text-decoration:none;font-weight:600;padding:11px 18px;border-radius:9px;border-bottom:2px solid #c4953f">${esc(label)}</a></p>`;
}

export function verifyEmailMail(p: { name: string; link: string }) {
  return {
    subject: "Confirm your email",
    html: layout("Confirm your email", `<p>Hi ${esc(p.name)},</p><p>Confirm this address to connect Shopify, Meta and your other tools.</p>${button(p.link, "Confirm email")}<p style="color:#5b616c;font-size:12px">The link works for 24 hours. If you didn't sign up, ignore this mail.</p>`),
    text: `Hi ${p.name},\n\nConfirm this address to connect Shopify, Meta and your other tools:\n${p.link}\n\nThe link works for 24 hours. If you didn't sign up, ignore this mail.`,
  };
}

export function resetPasswordMail(p: { link: string }) {
  return {
    subject: "Reset your password",
    html: layout("Reset your password", `<p>Someone asked to reset the password for this email.</p>${button(p.link, "Choose a new password")}<p style="color:#5b616c;font-size:12px">The link works for 1 hour. If it wasn't you, ignore this mail; your password stays the same.</p>`),
    text: `Someone asked to reset the password for this email.\n\nChoose a new password: ${p.link}\n\nThe link works for 1 hour. If it wasn't you, ignore this mail; your password stays the same.`,
  };
}

export interface PocCard {
  name: string;
  email: string;
  phone?: string | null;
  photoUrl?: string | null;
  bookingUrl?: string | null;
}

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("");
}

function pocBlock(poc: PocCard): string {
  const avatar = poc.photoUrl
    ? `<img src="${esc(poc.photoUrl)}" width="44" height="44" alt="" style="border-radius:22px;display:block">`
    : `<div style="width:44px;height:44px;border-radius:22px;background:#fbf5e9;color:#7a520f;font-weight:700;font-size:16px;line-height:44px;text-align:center">${esc(initials(poc.name))}</div>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:16px 0;border:1px solid #eceef1;border-radius:12px;width:100%"><tr>
<td style="padding:14px;width:44px">${avatar}</td>
<td style="padding:14px 14px 14px 0"><div style="font-weight:700;color:#15171b">${esc(poc.name)}</div><div style="font-size:12px;color:#5b616c">Your onboarding manager · ${esc(poc.email)}${poc.phone ? ` · ${esc(poc.phone)}` : ""}</div></td>
</tr></table>`;
}

export function welcomeMail(p: { name: string; storeName: string; dashboardUrl: string; poc: PocCard }) {
  // Calls are booked on the shared calendar in the dashboard (lib/onboardingCall.ts).
  const book = button(p.dashboardUrl, "Book your onboarding call");
  return {
    subject: `Welcome, ${p.storeName} is set up`,
    html: layout(`Welcome to your dashboard`, `<p>Hi ${esc(p.name)},</p><p>Your workspace for <b>${esc(p.storeName)}</b> is ready in setup mode. You can look around and connect Shopify and Meta Ads now. Nothing contacts your customers or spends money until your store goes live.</p>${pocBlock(p.poc)}${book}<p><a href="${esc(p.dashboardUrl)}" style="color:#7a520f">Open your dashboard</a></p>`),
    text: `Hi ${p.name},\n\nYour workspace for ${p.storeName} is ready in setup mode. You can look around and connect Shopify and Meta Ads now. Nothing contacts your customers or spends money until your store goes live.\n\nYour onboarding manager: ${p.poc.name} (${p.poc.email}${p.poc.phone ? `, ${p.poc.phone}` : ""})\nBook your onboarding call from your dashboard: ${p.dashboardUrl}`,
  };
}

export function pocNewStoreMail(p: { pocName: string; storeName: string; storeId: string; contactName: string; contactEmail: string; contactPhone: string; website: string; platform: string; ordersBand: string; courier: string; adminUrl: string }) {
  const rows = [
    ["Store", `${p.storeName} (${p.storeId})`],
    ["Contact", `${p.contactName}, ${p.contactEmail}, ${p.contactPhone}`],
    ["Website", `${p.website} (${p.platform})`],
    ["Orders / month", p.ordersBand],
    ["Courier aggregator", p.courier],
  ];
  return {
    subject: `New store assigned to you: ${p.storeName}`,
    html: layout("New store assigned to you", `<p>Hi ${esc(p.pocName)},</p><table role="presentation" cellpadding="0" cellspacing="0" style="font-size:13px">${rows.map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#5b616c">${esc(k)}</td><td style="padding:3px 0">${esc(v)}</td></tr>`).join("")}</table>${button(p.adminUrl, "Open in admin console")}`),
    text: `Hi ${p.pocName},\n\n${rows.map(([k, v]) => `${k}: ${v}`).join("\n")}\n\nAdmin console: ${p.adminUrl}`,
  };
}

export function callBookedMail(p: { name: string; storeName: string; when: string; dashboardUrl: string; pocName: string }) {
  return {
    subject: `Onboarding call booked: ${p.when}`,
    html: layout("Your onboarding call is booked", `<p>Hi ${esc(p.name)},</p><p>Your onboarding call for <b>${esc(p.storeName)}</b> is booked for <b>${esc(p.when)}</b> (1 hour) with ${esc(p.pocName)}. They will send you the call link before the call.</p><p>Need another time? Reschedule from your setup checklist.</p>${button(p.dashboardUrl, "Open your dashboard")}`),
    text: `Hi ${p.name},

Your onboarding call for ${p.storeName} is booked for ${p.when} (1 hour) with ${p.pocName}. They will send you the call link before the call.

Need another time? Reschedule from your setup checklist: ${p.dashboardUrl}`,
  };
}

export function pocCallBookedMail(p: { pocName: string; storeName: string; storeId: string; when: string; previous: string | null; contact: string; adminUrl: string }) {
  const what = p.previous ? `moved their onboarding call from ${p.previous} to` : "booked their onboarding call for";
  return {
    subject: `${p.storeName}: onboarding call ${p.when}`,
    html: layout(`${p.storeName} ${p.previous ? "moved" : "booked"} a call`, `<p>Hi ${esc(p.pocName)},</p><p><b>${esc(p.storeName)}</b> (${esc(p.storeId)}) ${what} <b>${esc(p.when)}</b> (1 hour).</p><p>Contact: ${esc(p.contact)}</p><p>Send them the call link before the call.</p>${button(p.adminUrl, "Open in the console")}`),
    text: `Hi ${p.pocName},

${p.storeName} (${p.storeId}) ${what} ${p.when} (1 hour).
Contact: ${p.contact}

Send them the call link before the call.
${p.adminUrl}`,
  };
}

export function storeLiveMail(p: { name: string; storeName: string; dashboardUrl: string }) {
  return {
    subject: `${p.storeName} is live`,
    html: layout(`${p.storeName} is live`, `<p>Hi ${esc(p.name)},</p><p>Your store is live. Calls, WhatsApp messages, courier bookings and automations are now switched on as configured with your onboarding manager.</p>${button(p.dashboardUrl, "Open your dashboard")}`),
    text: `Hi ${p.name},\n\nYour store is live. Calls, WhatsApp messages, courier bookings and automations are now switched on as configured with your onboarding manager.\n\n${p.dashboardUrl}`,
  };
}
