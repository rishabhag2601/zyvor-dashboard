// Shipmozo (shipping-api.com) client. Auth is a static public-key/private-key
// pair sent as request headers — no token exchange. Keys resolved per brand:
//   {BRAND}_SHIPMOZO_PUBLIC_KEY / _SHIPMOZO_PRIVATE_KEY (env)
//   {brand}:shipmozo_public_key / _private_key (Setting table)
// Towish keeps its legacy un-prefixed fallbacks (env SHIPMOZO_*, DB shipmozo_*).
// Base URL must have NO trailing slash (per docs — a trailing slash triggers CORS errors).
import type { StoreId } from "../../../lib/stores";
import { createLimiter, noteRateLimitHeaders, PRIORITY } from "../../../lib/rateLimiter";
import { assertStoreLive, type LiveCapability } from "../../../lib/storeStatus";
import { revealSetting } from "../../../lib/secretBox";

export const BASE = "https://shipping-api.com/app/api/v1";

// Shared cross-process budget (see lib/rateLimiter.ts) — this app-side client
// previously had NO rate limiting at all (only the standalone cron's
// smGetThrottled paced its own v1 calls); every app route calling smGet/
// smPost now funnels through the same shared "shipping_api_v1" bucket the
// cron reads/writes, so the two no longer independently risk summing past
// Shipmozo's real ~500-req rolling-window cap.
export const V1_PRIORITY = PRIORITY;
const v1Limiter = createLimiter("shipping_api_v1", { maxConcurrent: 5 });
const V1_MAX_RETRIES = 3;

// Cloudflare fronts shipping-api.com and returns a 429 as an HTML page, not
// JSON (confirmed live — see scripts/sync-zyvor.mjs) — must be detected from
// status before assuming res.json() will parse.
async function v1Fetch(url: string, init: RequestInit, brand: StoreId, priority: number, attempt = 0): Promise<Response> {
  const res = await v1Limiter.run(brand, priority, () => fetch(url, init));
  await noteRateLimitHeaders(brand, "shipping_api_v1", res.headers);
  if (res.status === 429) {
    if (attempt >= V1_MAX_RETRIES) return res; // let the caller's res.json() surface the failure rather than looping forever
    const retryAfter = Number(res.headers.get("retry-after")) || 5;
    await new Promise((r) => setTimeout(r, Math.min(retryAfter * 1000, 30_000)));
    return v1Fetch(url, init, brand, priority, attempt + 1);
  }
  return res;
}

interface SmCreds {
  publicKey: string;
  privateKey: string;
}

async function getCreds(brand: StoreId): Promise<SmCreds | null> {
  const p = brand.toUpperCase();
  const legacy = brand === "towish";
  const envPub = process.env[`${p}_SHIPMOZO_PUBLIC_KEY`] || (legacy ? process.env.SHIPMOZO_PUBLIC_KEY : "");
  const envPriv = process.env[`${p}_SHIPMOZO_PRIVATE_KEY`] || (legacy ? process.env.SHIPMOZO_PRIVATE_KEY : "");
  if (envPub && envPriv) {
    return { publicKey: envPub, privateKey: envPriv };
  }
  try {
    const { mainDb: db } = await import("../../../lib/db");
    const pubKey = legacy ? "shipmozo_public_key" : `${brand}:shipmozo_public_key`;
    const privKey = legacy ? "shipmozo_private_key" : `${brand}:shipmozo_private_key`;
    const [pub, priv] = await Promise.all([
      db.setting.findUnique({ where: { key: pubKey } }),
      db.setting.findUnique({ where: { key: privKey } }),
    ]);
    if (pub?.value && priv?.value) {
      return { publicKey: revealSetting(pub.value)!, privateKey: revealSetting(priv.value)! };
    }
  } catch (err) {
    if (err instanceof Error && /authenticate|PLATFORM_ENCRYPTION_KEY/.test(err.message)) throw err; // sealed value, wrong key
  }
  return null;
}

export async function isShipmozoConfigured(brand: StoreId = "towish"): Promise<boolean> {
  return !!(await getCreds(brand));
}

// Exported so callers that need raw fetch() (e.g. to inspect content-type
// before parsing, for endpoints whose response shape isn't confirmed yet)
// can reuse the exact same credential/header resolution smGet/smPost use.
export async function headers(brand: StoreId): Promise<Record<string, string>> {
  const creds = await getCreds(brand);
  if (!creds) throw new Error("Shipmozo credentials not configured");
  return {
    "Content-Type": "application/json",
    "public-key": creds.publicKey,
    "private-key": creds.privateKey,
  };
}

// GET — path may already include query string / path params. `priority` (see
// V1_PRIORITY / lib/rateLimiter.ts) defaults to NORMAL; pass HIGH for
// interactive cancel/assign/label/single-order-tracking calls so they never
// queue behind a background burst against the shared budget.
export async function smGet<T = unknown>(path: string, brand: StoreId = "towish", priority: number = V1_PRIORITY.NORMAL): Promise<SmResponse<T>> {
  const res = await v1Fetch(`${BASE}${path}`, { method: "GET", headers: await headers(brand) }, brand, priority);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Shipmozo v1 returned ${res.status} non-JSON (likely rate-limited or blocked). Body starts: ${text.slice(0, 200)}`);
  }
}

// v1 POSTs that book, cancel or schedule (wallet spend / courier action).
// The rest (rate-calculator, pincode-serviceability, warehouses) only read or
// set up, and stay open for a store in SETUP.
const LIVE_ONLY_V1_POSTS: Record<string, LiveCapability> = {
  "/push-order": "courier_booking",
  "/push-return-order": "courier_booking",
  "/assign-courier": "courier_booking",
  "/auto-assign-order": "courier_booking",
  "/schedule-pickup": "pickup",
  "/cancel-order": "order_cancel",
};

export async function smPost<T = unknown>(path: string, body: object, brand: StoreId = "towish", priority: number = V1_PRIORITY.NORMAL): Promise<SmResponse<T>> {
  const capability = LIVE_ONLY_V1_POSTS[path];
  if (capability) await assertStoreLive(brand, capability);
  const res = await v1Fetch(`${BASE}${path}`, {
    method: "POST",
    headers: await headers(brand),
    body: JSON.stringify(body),
  }, brand, priority);
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Shipmozo v1 returned ${res.status} non-JSON (likely rate-limited or blocked). Body starts: ${text.slice(0, 200)}`);
  }
}

// Login utility — exchanges panel username/password for the key pair.
export async function smLogin(username: string, password: string): Promise<SmResponse> {
  const res = await fetch(`${BASE}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  return res.json();
}

export interface SmResponse<T = unknown> {
  result: string; // "1" success | "0" failure
  message: string;
  data: T;
}

export function smOk(json: SmResponse): boolean {
  return json?.result === "1";
}
