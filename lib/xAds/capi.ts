// X (Twitter) Conversions API: one server-side Purchase per Shopify order.
// The X pixel in theme.liquid never sees a purchase because checkout runs on
// Shiprocket Fastrr, so the Shopify webhook (app/api/whatsapp/webhook/shopify)
// hands each Zyvor order here, after its response has gone back to Shopify.
//
// Env (Zyvor only for now):
//   X_ADS_CONSUMER_KEY / _SECRET, X_ADS_ACCESS_TOKEN / _SECRET  OAuth 1.0a keys
//   X_PIXEL_ID, X_PURCHASE_EVENT_ID                             pixel + event
//   X_CAPI_DRY_RUN=true    build + store the payload, never call X
//   X_CAPI_SEND_ON=created (default) send on orders/create
//                 =confirmed  prepaid / partly paid: send when paid; pure COD:
//                             send once confirmed (1st/2nd Call ORDER_CONFIRMED,
//                             incl. the WhatsApp Confirm button, an AI-call
//                             confirm, or the COD_CONFIRMED tag). Swept by
//                             sweepXConversions() on every wa-process cron tick.
//
// Until X approves Ads API access every send gets 401/403 and is stored as
// auth_pending. retryAuthPending() (same cron tick, at most every 3 hours)
// re-sends them oldest first; a conversion older than X_MAX_AGE_DAYS, or one
// X calls too old, becomes "expired". dry_run rows are never re-sent.
//
// Every order gets one XConversion row (zyvor.db); its unique (brand, orderId)
// key is the "never send twice" guard. Rows hold hashed identifiers only.
import crypto from "node:crypto";
import { getDb, mainDb } from "../db";
import type { StoreId } from "../stores";
import { isAiConfirmed } from "../voiceAgent/aiCalling";
import { orderNameCandidates } from "../orderName";

export const X_CAPI_BRAND: StoreId = "zyvor";
const API_BASE = "https://ads-api.x.com/12/measurement/conversions";
const RETRY_DELAYS_MS = [2_000, 8_000, 30_000]; // up to 3 retries, 5xx / 429 only
const X_MAX_AGE_DAYS = 7;
const AUTH_RETRY_EVERY_MS = 3 * 60 * 60_000;
const AUTH_RETRY_BATCH = 50;
const AUTH_RETRY_SETTING = "zyvor:x_capi_auth_retry_at"; // mainDb, last run start (ISO)

export type XSendOn = "created" | "confirmed";

export function xConfig() {
  return {
    consumerKey: process.env.X_ADS_CONSUMER_KEY ?? "",
    consumerSecret: process.env.X_ADS_CONSUMER_SECRET ?? "",
    accessToken: process.env.X_ADS_ACCESS_TOKEN ?? "",
    accessSecret: process.env.X_ADS_ACCESS_SECRET ?? "",
    pixelId: process.env.X_PIXEL_ID ?? "",
    eventId: process.env.X_PURCHASE_EVENT_ID ?? "",
    dryRun: (process.env.X_CAPI_DRY_RUN ?? "true").toLowerCase() !== "false",
    sendOn: ((process.env.X_CAPI_SEND_ON ?? "created").toLowerCase() === "confirmed" ? "confirmed" : "created") as XSendOn,
  };
}

// ── order payload (only the fields we read) ─────────────────────────────────
interface Addr { phone?: string | null }
export interface XOrderPayload {
  id: number | string;
  name: string;
  created_at?: string;
  email?: string | null;
  phone?: string | null;
  total_price?: string;
  financial_status?: string;
  gateway?: string;
  payment_gateway_names?: string[];
  test?: boolean;
  cancelled_at?: string | null;
  landing_site?: string | null;
  note_attributes?: { name: string; value: string | null }[];
  client_details?: { browser_ip?: string | null; user_agent?: string | null } | null;
  customer?: { phone?: string | null; email?: string | null } | null;
  shipping_address?: Addr | null;
  billing_address?: Addr | null;
  line_items?: { quantity: number }[];
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s, "utf8").digest("hex");

// E.164 for India: 10 digits → +91…, 0 + 10 digits → +91…, 91 + 10 digits kept.
export function e164Phone(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  if (d.length === 10) return `+91${d}`;
  if (d.length === 11 && d.startsWith("0")) return `+91${d.slice(1)}`;
  if (d.length === 12 && d.startsWith("91")) return `+${d}`;
  if (d.length >= 8 && d.length <= 15) return `+${d}`; // other country, already with its code
  return null;
}

// No placeholder emails seen on real Fastrr orders (2026-11-11: missing email
// is just empty), but drop the obvious generated shapes in case one appears.
const PLACEHOLDER_EMAIL = /(@(example\.|fastrr|shiprocket|pickrr|noemail|no-?reply))|^(no|none|na|test|guest|dummy)@/i;
export function cleanEmail(raw: string | null | undefined): string | null {
  const e = (raw ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) || PLACEHOLDER_EMAIL.test(e)) return null;
  return e;
}

function noteAttr(p: XOrderPayload, name: string): string {
  return (p.note_attributes ?? []).find((n) => n.name?.toLowerCase() === name)?.value?.trim() ?? "";
}

function twclidFromUrl(url: string | null | undefined): string {
  if (!url) return "";
  try {
    return new URL(url, "https://zyvor.fashion").searchParams.get("twclid") ?? "";
  } catch {
    return "";
  }
}

export interface BuiltConversion {
  orderId: string;
  value: number;
  numberItems: number;
  identifierTypes: string[];
  body: { conversions: Record<string, unknown>[] };
}

// Full X request body for one order. Fastrr puts the buyer's IP, user agent
// and landing URL in note_attributes (client_details is null on its orders),
// so each falls back to those.
export function buildConversion(p: XOrderPayload, eventId = xConfig().eventId): BuiltConversion {
  const identifiers: Record<string, string>[] = [];
  const types: string[] = [];

  const twclid = noteAttr(p, "twclid") || twclidFromUrl(p.landing_site) || twclidFromUrl(noteAttr(p, "landing_page_url"));
  if (twclid) { identifiers.push({ twclid }); types.push("twclid"); }

  const phone = e164Phone(p.phone || p.customer?.phone || p.shipping_address?.phone || p.billing_address?.phone);
  if (phone) { identifiers.push({ hashed_phone_number: sha256(phone) }); types.push("phone"); }

  const email = cleanEmail(p.email || p.customer?.email);
  if (email) { identifiers.push({ hashed_email: sha256(email) }); types.push("email"); }

  // X only matches on IP + user agent as a pair.
  const ip = p.client_details?.browser_ip || noteAttr(p, "ipv4_address");
  const ua = p.client_details?.user_agent || noteAttr(p, "user_agent");
  if (ip && ua) { identifiers.push({ ip_address: ip, user_agent: ua }); types.push("ip+ua"); }

  const value = Math.round(parseFloat(p.total_price ?? "0") * 100) / 100;
  const numberItems = (p.line_items ?? []).reduce((n, li) => n + (li.quantity || 0), 0);
  const orderId = String(p.id);
  return {
    orderId,
    value,
    numberItems,
    identifierTypes: types,
    body: {
      conversions: [{
        conversion_time: new Date(p.created_at ?? Date.now()).toISOString(),
        event_id: eventId,
        conversion_id: orderId,
        value,
        price_currency: "INR",
        number_items: numberItems,
        identifiers,
      }],
    },
  };
}

// Pure COD only (Fastrr PPCOD is "partially_paid", already confirmed in the
// dashboard), same rule as lib/whatsapp/shopify.ts isCOD().
function isPureCod(p: XOrderPayload): boolean {
  if (p.financial_status === "partially_paid" || p.financial_status === "paid") return false;
  const gw = [p.gateway ?? "", ...(p.payment_gateway_names ?? [])].join(" ").toLowerCase();
  return /cash on delivery|\bcod\b/.test(gw) || p.financial_status === "pending";
}

// ── OAuth 1.0a (HMAC-SHA1). A JSON body is not part of the signature. ──────
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

function oauthHeader(method: string, url: string): string {
  const c = xConfig();
  const params: Record<string, string> = {
    oauth_consumer_key: c.consumerKey,
    oauth_nonce: crypto.randomBytes(16).toString("hex"),
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: c.accessToken,
    oauth_version: "1.0",
  };
  const paramStr = Object.keys(params).sort().map((k) => `${enc(k)}=${enc(params[k])}`).join("&");
  const base = `${method.toUpperCase()}&${enc(url)}&${enc(paramStr)}`;
  params.oauth_signature = crypto.createHmac("sha1", `${enc(c.consumerSecret)}&${enc(c.accessSecret)}`).update(base).digest("base64");
  return "OAuth " + Object.keys(params).sort().map((k) => `${enc(k)}="${enc(params[k])}"`).join(", ");
}

// ── sending ─────────────────────────────────────────────────────────────────
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendRow(brand: StoreId, rowId: number): Promise<void> {
  const db = getDb(brand);
  const row = await db.xConversion.findUnique({ where: { id: rowId } });
  if (!row) return;
  const c = xConfig();

  if (c.dryRun) {
    await db.xConversion.update({ where: { id: rowId }, data: { status: "dry_run", response: "dry run: not sent" } });
    console.log(`[x-capi] dry run ${row.orderName} value=${row.value} ids=${row.identifiers} payload=${row.payload}`);
    return;
  }
  if (!c.consumerKey || !c.consumerSecret || !c.accessToken || !c.accessSecret || !c.pixelId) {
    await db.xConversion.update({ where: { id: rowId }, data: { status: "failed", response: "missing X_ADS_* / X_PIXEL_ID env" } });
    console.error(`[x-capi] ${row.orderName}: missing X_ADS_* / X_PIXEL_ID env`);
    return;
  }

  if (tooOld(row.payload)) {
    await db.xConversion.update({ where: { id: rowId }, data: { status: "expired", response: `conversion_time older than ${X_MAX_AGE_DAYS} days, not sent` } });
    return;
  }

  const url = `${API_BASE}/${c.pixelId}`;
  let attempts = row.attempts;
  for (let i = 0; ; i++) {
    attempts++;
    let status = 0;
    let text = "";
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { Authorization: oauthHeader("POST", url), "Content-Type": "application/json" },
        body: row.payload,
        signal: AbortSignal.timeout(20_000),
      });
      status = res.status;
      text = (await res.text()).slice(0, 4000);
    } catch (e) {
      text = `network error: ${e instanceof Error ? e.message : String(e)}`;
    }

    if (status >= 200 && status < 300) {
      await db.xConversion.update({ where: { id: rowId }, data: { status: "sent", attempts, httpStatus: status, response: text, sentAt: new Date() } });
      console.log(`[x-capi] sent ${row.orderName} (${status}) ${text}`);
      return;
    }
    const retryable = status === 0 || status === 429 || status >= 500;
    if (retryable && i < RETRY_DELAYS_MS.length) {
      console.warn(`[x-capi] ${row.orderName} attempt ${attempts} got ${status || "no response"}, retrying: ${text}`);
      await db.xConversion.update({ where: { id: rowId }, data: { attempts, httpStatus: status || null, response: text } });
      await sleep(RETRY_DELAYS_MS[i]);
      continue;
    }
    const authPending = status === 401 || status === 403;
    const expired = !authPending && status >= 400 && TOO_OLD_ERROR.test(text);
    const note = authPending ? `X refused auth (${status}): Ads API access probably not approved yet. ${text}` : text;
    const final = authPending ? "auth_pending" : expired ? "expired" : "failed";
    await db.xConversion.update({ where: { id: rowId }, data: { status: final, attempts, httpStatus: status || null, response: note } });
    console.error(`[x-capi] ${row.orderName} ${final.toUpperCase()} (${status}): ${text}`);
    return;
  }
}

// X's wording for a conversion outside its window is not documented; match
// the likely phrasings on the error text.
const TOO_OLD_ERROR = /too old|older than|outside (of )?(the )?(attribution |conversion )?window|conversion_time[^"]{0,80}(past|old|range|window)/i;

function tooOld(payload: string): boolean {
  try {
    const t = JSON.parse(payload)?.conversions?.[0]?.conversion_time;
    return Boolean(t) && Date.now() - new Date(t).getTime() > X_MAX_AGE_DAYS * 86_400_000;
  } catch {
    return false;
  }
}

// orders/create. Reserves the order's row first (unique key), so a repeated
// webhook finds it and stops. Never throws: called after the webhook replied.
export async function handleOrderCreated(brand: StoreId, p: XOrderPayload): Promise<void> {
  if (brand !== X_CAPI_BRAND) return;
  try {
    if (p.test) return;
    if (p.cancelled_at) return;
    const c = xConfig();
    const built = buildConversion(p, c.eventId);
    const isCod = isPureCod(p);
    const db = getDb(brand);
    const base = {
      brand, orderId: built.orderId, orderName: p.name, value: built.value, numberItems: built.numberItems,
      identifiers: built.identifierTypes.join(","), isCod, payload: JSON.stringify(built.body),
    };
    if (!built.identifierTypes.length) {
      await db.xConversion.create({ data: { ...base, status: "skipped", response: "no identifier available" } }).catch(() => {});
      return;
    }
    const wait = c.sendOn === "confirmed" && isCod;
    let row;
    try {
      row = await db.xConversion.create({ data: { ...base, status: wait ? "waiting" : "sending" } });
    } catch {
      return; // already recorded: duplicate webhook delivery
    }
    if (!wait) await sendRow(brand, row.id);
  } catch (e) {
    console.error("[x-capi] orders/create", p?.name, e);
  }
}

// orders/paid: a waiting COD order whose money arrived counts as confirmed.
export async function handleOrderPaid(brand: StoreId, p: XOrderPayload): Promise<void> {
  if (brand !== X_CAPI_BRAND) return;
  try {
    const db = getDb(brand);
    const claimed = await db.xConversion.updateMany({ where: { brand, orderId: String(p.id), status: "waiting" }, data: { status: "sending" } });
    if (!claimed.count) return;
    const row = await db.xConversion.findUnique({ where: { brand_orderId: { brand, orderId: String(p.id) } } });
    if (row) await sendRow(brand, row.id);
  } catch (e) {
    console.error("[x-capi] orders/paid", p?.name, e);
  }
}

// orders/cancelled: an order still waiting is never sent.
export async function handleOrderCancelled(brand: StoreId, p: XOrderPayload): Promise<void> {
  if (brand !== X_CAPI_BRAND) return;
  try {
    await getDb(brand).xConversion.updateMany({
      where: { brand, orderId: String(p.id), status: "waiting" },
      data: { status: "skipped", response: "order cancelled before confirmation" },
    });
  } catch (e) {
    console.error("[x-capi] orders/cancelled", p?.name, e);
  }
}

// Cron sweep (wa-process tick): sends waiting COD orders that got confirmed,
// and re-sends rows left in "sending" by a dashboard restart mid-send.
export async function sweepXConversions(brand: StoreId = X_CAPI_BRAND): Promise<{ confirmed: number; resumed: number }> {
  const db = getDb(brand);
  let confirmed = 0;
  let resumed = 0;

  const stuck = await db.xConversion.findMany({
    where: { brand, status: "sending", updatedAt: { lt: new Date(Date.now() - 10 * 60_000) } },
    take: 20,
  });
  for (const r of stuck) {
    await sendRow(brand, r.id);
    resumed++;
  }

  if (xConfig().sendOn !== "confirmed") return { confirmed, resumed };
  const waiting = await db.xConversion.findMany({ where: { brand, status: "waiting" }, take: 200 });
  if (!waiting.length) return { confirmed, resumed };

  const names = waiting.flatMap((w) => orderNameCandidates(w.orderName));
  const [calls, aiCalls, orders] = await Promise.all([
    db.orderCall.findMany({ where: { brand, orderName: { in: names }, outcome: "ORDER_CONFIRMED" }, select: { orderName: true } }),
    db.aiCallOrder.findMany({ where: { brand, orderName: { in: names } }, select: { orderName: true, outcome: true } }),
    db.order.findMany({ where: { name: { in: names } }, select: { name: true, tags: true } }),
  ]);
  const ok = new Set<string>(calls.map((c) => c.orderName));
  for (const a of aiCalls) if (isAiConfirmed(a.outcome)) ok.add(a.orderName);
  for (const o of orders) if (o.tags.includes("COD_CONFIRMED")) ok.add(o.name);

  for (const w of waiting) {
    if (!orderNameCandidates(w.orderName).some((n) => ok.has(n))) continue;
    const claimed = await db.xConversion.updateMany({ where: { id: w.id, status: "waiting" }, data: { status: "sending" } });
    if (!claimed.count) continue;
    await sendRow(brand, w.id);
    confirmed++;
  }
  return { confirmed, resumed };
}

// auth_pending re-send, at most every 3 hours, oldest first, 50 per run.
// Claims each row (auth_pending → sending) so two ticks never send one order
// twice; the (brand, orderId) unique key still holds one row per order.
export async function retryAuthPending(brand: StoreId = X_CAPI_BRAND): Promise<{ ran: boolean; retried: number; sent: number; expired: number; stillPending: number }> {
  const none = { ran: false, retried: 0, sent: 0, expired: 0, stillPending: 0 };
  if (xConfig().dryRun) return none;
  const last = await mainDb.setting.findUnique({ where: { key: AUTH_RETRY_SETTING } });
  if (last && Date.now() - new Date(last.value).getTime() < AUTH_RETRY_EVERY_MS) return none;
  await mainDb.setting.upsert({ where: { key: AUTH_RETRY_SETTING }, update: { value: new Date().toISOString() }, create: { key: AUTH_RETRY_SETTING, value: new Date().toISOString() } });

  const db = getDb(brand);
  const rows = await db.xConversion.findMany({ where: { brand, status: "auth_pending" }, orderBy: { createdAt: "asc" }, take: AUTH_RETRY_BATCH });
  const out = { ...none, ran: true };
  for (const r of rows) {
    if (tooOld(r.payload)) {
      await db.xConversion.updateMany({ where: { id: r.id, status: "auth_pending" }, data: { status: "expired", response: `conversion_time older than ${X_MAX_AGE_DAYS} days, not retried. Last X reply: ${r.response}`.slice(0, 4000) } });
      out.expired++;
      continue;
    }
    const claimed = await db.xConversion.updateMany({ where: { id: r.id, status: "auth_pending" }, data: { status: "sending" } });
    if (!claimed.count) continue;
    await sendRow(brand, r.id);
    out.retried++;
    const after = await db.xConversion.findUnique({ where: { id: r.id }, select: { status: true } });
    if (after?.status === "sent") out.sent++;
    else if (after?.status === "expired") out.expired++;
    else if (after?.status === "auth_pending") out.stillPending++;
  }
  if (out.retried || out.expired) console.log(`[x-capi] auth_pending retry: ${JSON.stringify(out)}`);
  return out;
}
