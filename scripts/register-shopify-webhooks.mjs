#!/usr/bin/env node
// Registers the WhatsApp-engine webhook subscriptions with a store's Shopify.
// Idempotent-ish: skips topics already pointing at our address.
//
//   APP_URL=https://tech.zyvor.fashion node --env-file=.env.local scripts/register-shopify-webhooks.mjs zyvor
//
// Reads {BRAND}_SHOPIFY_STORE + CLIENT_ID/SECRET (or {BRAND}_SHOPIFY_ACCESS_TOKEN).
// Webhooks created by the app are signed with its client secret, which is
// what /api/whatsapp/webhook/shopify verifies against.
const brand = (process.argv[2] || "").toLowerCase();
if (!brand) { console.error("usage: register-shopify-webhooks.mjs <brand>"); process.exit(1); }

const P = brand.toUpperCase();
const domain = process.env[`${P}_SHOPIFY_STORE`] || (brand === "towish" ? process.env.SHOPIFY_STORE_DOMAIN : "");
const appUrl = process.env.APP_URL;
if (!domain) { console.error(`missing ${P}_SHOPIFY_STORE`); process.exit(1); }
if (!appUrl) { console.error("missing APP_URL (public base, e.g. https://dash.example.com)"); process.exit(1); }

const TOPICS = [
  "orders/create", "orders/paid", "orders/cancelled", "orders/fulfilled",
  "fulfillments/create", "fulfillments/update", "checkouts/create", "checkouts/update",
];
const address = `${appUrl.replace(/\/$/, "")}/api/whatsapp/webhook/shopify`;

// client_credentials first, like lib/shopify.ts: the static tokens in
// .env.local can be stale (Zyvor's was rejected on 2026-11-11).
async function token() {
  const id = process.env[`${P}_SHOPIFY_CLIENT_ID`], secret = process.env[`${P}_SHOPIFY_CLIENT_SECRET`];
  const stat = process.env[`${P}_SHOPIFY_ACCESS_TOKEN`] || (brand === "towish" ? process.env.SHOPIFY_ACCESS_TOKEN : "");
  if (!id || !secret) {
    if (stat) return stat;
    throw new Error("no token and no client credentials");
  }
  const r = await fetch(`https://${domain}/admin/oauth/access_token`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "client_credentials", client_id: id, client_secret: secret }),
  });
  const d = await r.json();
  if (!d.access_token) throw new Error("token mint failed");
  return d.access_token;
}

const tok = await token();
const api = `https://${domain}/admin/api/2024-01`;
const headers = { "X-Shopify-Access-Token": tok, "Content-Type": "application/json" };

const existing = await fetch(`${api}/webhooks.json?limit=250`, { headers }).then((r) => r.json());
const have = new Set((existing.webhooks || []).filter((w) => w.address === address).map((w) => w.topic));

for (const topic of TOPICS) {
  if (have.has(topic)) { console.log(`= ${topic} (already registered)`); continue; }
  const r = await fetch(`${api}/webhooks.json`, {
    method: "POST", headers,
    body: JSON.stringify({ webhook: { topic, address, format: "json" } }),
  });
  const d = await r.json();
  console.log(r.ok ? `+ ${topic}` : `! ${topic}: ${JSON.stringify(d.errors || d)}`);
}
console.log(`\nDone. Webhooks → ${address}`);
