// Integrations of signup stores: Shopify, Meta Ads and courier keys. Each
// connect call checks the credentials live before saving, saves them sealed
// (lib/secretBox.ts) in the store's "{store}:..." Setting rows (mainDb, the
// rows the existing resolvers in lib/shopify.ts, lib/meta.ts and
// app/api/shipmozo/client.ts already read), ticks the onboarding step and
// writes the audit log. Server-only. Legacy stores keep their env/Settings
// setup and never go through here.
import { mainDb, getDb } from "./db";
import { audit, platformDb } from "./platformDb";
import { sealSecret, revealSetting } from "./secretBox";
import { markStepDone } from "./onboarding";
import { fetchShopifyOrders } from "./shopify";
import { upsertMetaMetric, upsertShopifyMetric } from "./dailyMetric";
import { toISTDate } from "./format";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isLegacyStoreId } from "./stores";
import { SUPPORTED_COURIER_PROVIDERS } from "./courierProvider";
import { normalizeShopifyDomain } from "./provisioning";

const SHOPIFY_API = "2024-01";
const GRAPH = "https://graph.facebook.com/v21.0";

export class IntegrationError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "IntegrationError";
  }
}

async function setSetting(key: string, value: string) {
  await mainDb.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function getSetting(key: string): Promise<string | null> {
  return revealSetting((await mainDb.setting.findUnique({ where: { key } }))?.value);
}

async function signupStore(storeId: string) {
  if (isLegacyStoreId(storeId)) throw new IntegrationError("This store is set up by hand, not here", 400);
  const store = await platformDb.store.findUnique({ where: { id: storeId } });
  if (!store) throw new IntegrationError("Unknown store", 404);
  return store;
}

// Connecting tools needs a confirmed email (owner rule for signup).
async function requireVerified(storeId: string) {
  const store = await signupStore(storeId);
  if (!store.emailVerifiedAt) throw new IntegrationError("Confirm your email first (see the banner at the top)", 403);
  return store;
}

export interface ConnectionState {
  shopify: boolean;
  meta: boolean;
  courier: boolean;
}

export async function connectionState(storeId: string): Promise<ConnectionState> {
  const [shopify, metaToken, metaAccount, courierPub] = await Promise.all([
    mainDb.setting.findUnique({ where: { key: `${storeId}:shopify_access_token` } }),
    mainDb.setting.findUnique({ where: { key: `${storeId}:meta_access_token` } }),
    mainDb.setting.findUnique({ where: { key: `${storeId}:meta_ad_account_id` } }),
    mainDb.setting.findUnique({ where: { key: `${storeId}:shipmozo_public_key` } }),
  ]);
  return { shopify: !!shopify, meta: !!(metaToken && metaAccount), courier: !!courierPub };
}

// ── Shopify ─────────────────────────────────────────────────────────────

// Signup only asks for the brand's website (any platform), so the
// .myshopify.com address comes with the Shopify connect step. A given address
// wins over the stored one; it's saved only once Shopify accepts it.
function shopDomainFor(store: { shopifyDomain: string | null }, given: string | undefined): string {
  if (given?.trim()) {
    const d = normalizeShopifyDomain(given);
    if (!d) throw new IntegrationError("Enter your .myshopify.com address (e.g. your-store.myshopify.com) or your Shopify admin URL");
    return d;
  }
  if (!store.shopifyDomain) throw new IntegrationError("Enter your .myshopify.com address first");
  return store.shopifyDomain;
}

async function saveShopDomain(storeId: string, current: string | null, shop: string, actor: string) {
  if (current === shop) return;
  await platformDb.store.update({ where: { id: storeId }, data: { shopifyDomain: shop } });
  await audit(actor, "shopify.domain_set", storeId, { from: current, to: shop });
}

// Pasted Admin API access token (custom app in the client's Shopify admin,
// read scopes: orders, customers, products, analytics).
export async function connectShopifyToken(storeId: string, token: string, actor: string, shopDomain?: string): Promise<{ shop: string; imported: number | null }> {
  const store = await requireVerified(storeId);
  const t = token.trim();
  if (!/^shpat_[A-Za-z0-9]{20,}$/.test(t)) throw new IntegrationError("That doesn't look like an Admin API access token (it starts with shpat_)");
  const domain = shopDomainFor(store, shopDomain);
  const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API}/graphql.json`, {
    method: "POST",
    headers: { "X-Shopify-Access-Token": t, "Content-Type": "application/json" },
    body: JSON.stringify({ query: "{ shop { name myshopifyDomain } }" }),
  });
  const body = (await res.json().catch(() => ({}))) as { data?: { shop?: { name: string; myshopifyDomain: string } }; errors?: unknown };
  if (!res.ok || !body.data?.shop) throw new IntegrationError(`Shopify refused the token (${res.status}). Check the token and its scopes.`);
  if (body.data.shop.myshopifyDomain !== domain) throw new IntegrationError(`This token belongs to ${body.data.shop.myshopifyDomain}, not ${domain}`);
  await saveShopDomain(storeId, store.shopifyDomain, domain, actor);
  await saveShopifyToken(storeId, t, actor, "token");
  return { shop: body.data.shop.name, imported: await importShopifyOrders(storeId) };
}

export async function saveShopifyToken(storeId: string, token: string, actor: string, how: "token" | "oauth") {
  await setSetting(`${storeId}:shopify_access_token`, sealSecret(token));
  await markStepDone(storeId, "connect_shopify", "auto");
  await audit(actor, "shopify.connected", storeId, { how });
}

// The existing order import (same upserts as /api/refresh), last 90 days.
// Read-only towards Shopify, so it runs in SETUP. Returns null on a fetch
// failure (logged), never a fake 0.
export async function importShopifyOrders(storeId: string): Promise<number | null> {
  const orders = await fetchShopifyOrders(storeId, 90);
  if (!orders) {
    console.error(`[integrations] ${storeId}: Shopify order import failed`);
    await audit("system", "shopify.import_failed", storeId);
    return null;
  }
  const db = getDb(storeId);
  for (const o of orders) {
    const data = {
      name: o.name, brand: storeId, createdAt: new Date(o.createdAt), customerName: o.customerName,
      phone: o.phone, email: o.email, totalPrice: o.totalPrice, financialStatus: o.financialStatus,
      fulfillmentStatus: o.fulfillmentStatus, lineItemCount: o.lineItemCount, lineItems: JSON.stringify(o.lineItems),
    };
    await db.order.upsert({ where: { id: o.id }, create: { id: o.id, ...data }, update: data });
  }
  const byDate: Record<string, { orders: number; revenue: number; quantity: number }> = {};
  for (const o of orders) {
    const d = toISTDate(o.createdAt);
    byDate[d] ??= { orders: 0, revenue: 0, quantity: 0 };
    byDate[d].orders++;
    byDate[d].revenue += o.totalPrice;
    byDate[d].quantity += o.lineItemCount;
  }
  for (const [date, v] of Object.entries(byDate)) await upsertShopifyMetric(date, storeId, v.orders, v.revenue, v.quantity);
  return orders.length;
}

// ── Meta Ads ────────────────────────────────────────────────────────────

export async function connectMeta(storeId: string, token: string, adAccountId: string, actor: string): Promise<{ account: string; days: number | null }> {
  await requireVerified(storeId);
  const t = token.trim();
  const acct = adAccountId.trim().replace(/^act_/, "");
  if (!/^\d{5,25}$/.test(acct)) throw new IntegrationError("Ad account ID is the number after act_ in Ads Manager");
  if (t.length < 20) throw new IntegrationError("Paste a Meta access token with ads_read");
  const res = await fetch(`${GRAPH}/act_${acct}?${new URLSearchParams({ fields: "name,account_status", access_token: t })}`);
  const body = (await res.json().catch(() => ({}))) as { name?: string; error?: { message?: string } };
  if (!res.ok || !body.name) throw new IntegrationError(`Meta refused: ${body.error?.message ?? res.status}`);
  await setSetting(`${storeId}:meta_access_token`, sealSecret(t));
  await setSetting(`${storeId}:meta_ad_account_id`, acct);
  await markStepDone(storeId, "connect_meta", "auto");
  await audit(actor, "meta.connected", storeId, { account: acct });
  return { account: body.name, days: await importMetaDaily(storeId, 30) };
}

// Daily account-level spend, impressions, clicks, purchases and ROAS into
// DailyMetric (what Today and P&L read). Read-only towards Meta.
export async function importMetaDaily(storeId: string, days: number): Promise<number | null> {
  const token = await getSetting(`${storeId}:meta_access_token`);
  const acct = await getSetting(`${storeId}:meta_ad_account_id`);
  if (!token || !acct) return null;
  const until = toISTDate(new Date().toISOString());
  const since = toISTDate(new Date(Date.now() - days * 86400_000).toISOString());
  const params = new URLSearchParams({
    level: "account",
    time_increment: "1",
    fields: "spend,impressions,clicks,ctr,reach,actions,purchase_roas",
    time_range: JSON.stringify({ since, until }),
    access_token: token,
  });
  const res = await fetch(`${GRAPH}/act_${acct}/insights?${params}`);
  const body = (await res.json().catch(() => ({}))) as {
    data?: { date_start: string; spend?: string; impressions?: string; clicks?: string; ctr?: string; reach?: string; actions?: { action_type: string; value: string }[]; purchase_roas?: { value: string }[] }[];
    error?: { message?: string };
  };
  if (!res.ok || !body.data) {
    console.error(`[integrations] ${storeId}: Meta insights failed: ${body.error?.message ?? res.status}`);
    await audit("system", "meta.import_failed", storeId, { error: body.error?.message ?? res.status });
    return null;
  }
  for (const r of body.data) {
    const purchases = Number(r.actions?.find((a) => a.action_type === "purchase")?.value ?? 0);
    await upsertMetaMetric(r.date_start, storeId, Number(r.spend ?? 0), Number(r.impressions ?? 0), Number(r.clicks ?? 0), Number(r.ctr ?? 0), purchases, Number(r.purchase_roas?.[0]?.value ?? 0), Number(r.reach ?? 0));
  }
  return body.data.length;
}

// ── Courier aggregator (entered by the POC) ─────────────────────────────

export async function setCourierCredentials(storeId: string, provider: string, publicKey: string, privateKey: string, actor: string): Promise<void> {
  await signupStore(storeId);
  if (!SUPPORTED_COURIER_PROVIDERS.has(provider)) throw new IntegrationError(`No ${provider} client yet: only Shipmozo can be connected`);
  if (publicKey.trim().length < 8 || privateKey.trim().length < 8) throw new IntegrationError("Enter both keys");
  await platformDb.store.update({ where: { id: storeId }, data: { courierProvider: provider } });
  await setSetting(`${storeId}:shipmozo_public_key`, sealSecret(publicKey.trim()));
  await setSetting(`${storeId}:shipmozo_private_key`, sealSecret(privateKey.trim()));
  await audit(actor, "courier.credentials_set", storeId, { provider });
}

// Ticks the steps the app can see for itself. Called when the checklist loads.
export async function refreshAutoSteps(storeId: string): Promise<void> {
  const store = await platformDb.store.findUnique({ where: { id: storeId } });
  if (!store || isLegacyStoreId(storeId)) return;
  const c = await connectionState(storeId);
  if (store.emailVerifiedAt) await markStepDone(storeId, "verify_email", "auto");
  if (c.shopify) await markStepDone(storeId, "connect_shopify", "auto");
  if (c.meta) await markStepDone(storeId, "connect_meta", "auto");
  if (store.onboardingCallAt) await markStepDone(storeId, "book_call", "auto");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const users = await (getDb(storeId) as any).zyvorUser.count();
  if (users > 1) await markStepDone(storeId, "invite_team", "auto");
}

// ── Shopify OAuth (public app of the platform) ──────────────────────────
// PLATFORM_SHOPIFY_CLIENT_ID / _CLIENT_SECRET, redirect
// <PUBLIC_APP_URL>/api/onboarding/shopify/callback. The state carries the
// store id, the shop asked for and an HMAC, so the callback can't be pointed
// at another store or shop.

const OAUTH_SCOPES = "read_orders,read_customers,read_analytics,read_products";

export function shopifyOAuthConfigured(): boolean {
  return !!(process.env.PLATFORM_SHOPIFY_CLIENT_ID && process.env.PLATFORM_SHOPIFY_CLIENT_SECRET);
}

function stateMac(storeId: string, nonce: string, shop: string): string {
  return createHmac("sha256", process.env.PLATFORM_SHOPIFY_CLIENT_SECRET!).update(`${storeId}.${nonce}.${shop}`).digest("base64url");
}

export async function shopifyInstallUrl(storeId: string, redirectUri: string, shopDomain?: string): Promise<{ url: string; state: string }> {
  const store = await requireVerified(storeId);
  if (!shopifyOAuthConfigured()) throw new IntegrationError("Shopify app login isn't set up yet; paste an access token instead", 501);
  const shop = shopDomainFor(store, shopDomain);
  const nonce = randomBytes(16).toString("base64url");
  const state = `${storeId}.${nonce}.${Buffer.from(shop).toString("base64url")}.${stateMac(storeId, nonce, shop)}`;
  const url = `https://${shop}/admin/oauth/authorize?${new URLSearchParams({ client_id: process.env.PLATFORM_SHOPIFY_CLIENT_ID!, scope: OAUTH_SCOPES, redirect_uri: redirectUri, state })}`;
  return { url, state };
}

// Shopify signs the callback query with the app secret (hex HMAC-SHA256 of
// the sorted params without `hmac`).
export function verifyShopifyCallbackHmac(params: URLSearchParams): boolean {
  const given = params.get("hmac");
  if (!given || !process.env.PLATFORM_SHOPIFY_CLIENT_SECRET) return false;
  const msg = [...params.entries()].filter(([k]) => k !== "hmac" && k !== "signature").sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
  const want = createHmac("sha256", process.env.PLATFORM_SHOPIFY_CLIENT_SECRET).update(msg).digest("hex");
  return given.length === want.length && timingSafeEqual(Buffer.from(given), Buffer.from(want));
}

export async function completeShopifyOAuth(params: URLSearchParams, cookieState: string | undefined, sessionStore: string, actor: string): Promise<{ storeId: string; imported: number | null }> {
  if (!shopifyOAuthConfigured()) throw new IntegrationError("Shopify app login isn't set up", 501);
  const state = params.get("state") ?? "";
  const [storeId, nonce, shopB64, mac] = state.split(".");
  const asked = Buffer.from(shopB64 ?? "", "base64url").toString();
  if (!state || state !== cookieState || !storeId || !nonce || !asked || mac !== stateMac(storeId, nonce, asked)) throw new IntegrationError("This Shopify link has expired. Start again from your setup checklist.");
  if (storeId !== sessionStore) throw new IntegrationError("Log in to this store first", 403);
  if (!verifyShopifyCallbackHmac(params)) throw new IntegrationError("Shopify's signature didn't match", 400);
  const store = await requireVerified(storeId);
  const shop = params.get("shop");
  if (!shop || shop !== asked) throw new IntegrationError(`You approved ${shop}, but you asked to connect ${asked}`);
  const code = params.get("code");
  if (!code) throw new IntegrationError("Shopify sent no code");
  const res = await fetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: process.env.PLATFORM_SHOPIFY_CLIENT_ID, client_secret: process.env.PLATFORM_SHOPIFY_CLIENT_SECRET, code }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string };
  if (!res.ok || !body.access_token) throw new IntegrationError(`Shopify refused the code (${res.status})`, 502);
  await saveShopDomain(storeId, store.shopifyDomain, shop, actor);
  await saveShopifyToken(storeId, body.access_token, actor, "oauth");
  return { storeId, imported: await importShopifyOrders(storeId) };
}

// ── Periodic sync of signup stores (cron store-sync-cron.mjs) ───────────
// Read-only towards Shopify and Meta, so SETUP stores sync too. PAUSED and
// NEW stores are skipped. Each store's failure is reported, never hidden.

export interface StoreSyncResult {
  storeId: string;
  shopify: number | null | "not_connected";
  meta: number | null | "not_connected";
  error?: string;
}

export async function syncSignupStores(): Promise<StoreSyncResult[]> {
  const stores = await platformDb.store.findMany({ where: { legacy: false, status: { in: ["SETUP", "LIVE"] } }, select: { id: true } });
  const out: StoreSyncResult[] = [];
  for (const { id } of stores) {
    if (isLegacyStoreId(id)) continue;
    try {
      const c = await connectionState(id);
      out.push({
        storeId: id,
        shopify: c.shopify ? await importShopifyOrders(id) : "not_connected",
        meta: c.meta ? await importMetaDaily(id, 7) : "not_connected",
      });
    } catch (err) {
      out.push({ storeId: id, shopify: null, meta: null, error: (err as Error).message });
    }
  }
  return out;
}
