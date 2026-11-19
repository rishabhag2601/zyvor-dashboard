// Shared low-level client for webparex.in — the internal Shipmozo panel API,
// a different host from the documented shipping-api.com v1 API. Bearer JWT
// auth (WEBPAREX_TOKEN env var), not public/private key. Used by the NDR
// list, reattempt tickets, and bulk thermal label printing — all captured
// live from the logged-in panel via DevTools, none guessed.
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import { isLegacyStoreId } from "../../../lib/stores";
import { createLimiter, noteRateLimitHeaders, PRIORITY } from "../../../lib/rateLimiter";

// Per-brand panel accounts (2026-09-25). Zyvor uses the original unprefixed
// WEBPAREX_* credentials; Towish its own TOWISH_WEBPAREX_* login and token
// cache. Callers don't pass a brand: it comes from the request's active_store
// cookie (Towish only when that cookie says towish), so every existing Zyvor
// path — including cookie-less internal/cron requests — keeps Zyvor's account.
export type PanelBrand = "zyvor" | "towish";
const PANEL_CREDS: Record<PanelBrand, { user?: string; pass?: string; token?: string; userVar: string; cacheFile: string }> = {
  zyvor: { user: process.env.WEBPAREX_USERNAME, pass: process.env.WEBPAREX_PASSWORD, token: process.env.WEBPAREX_TOKEN, userVar: "WEBPAREX_USERNAME/WEBPAREX_PASSWORD", cacheFile: "webparex-token.json" },
  towish: { user: process.env.TOWISH_WEBPAREX_USERNAME, pass: process.env.TOWISH_WEBPAREX_PASSWORD, token: process.env.TOWISH_WEBPAREX_TOKEN, userVar: "TOWISH_WEBPAREX_USERNAME/TOWISH_WEBPAREX_PASSWORD", cacheFile: "webparex-token-towish.json" },
};

async function requestPanelBrand(): Promise<PanelBrand> {
  let store: string | undefined;
  try {
    store = (await cookies()).get("active_store")?.value;
  } catch {
    return "zyvor"; // outside a request (scripts, background work)
  }
  if (store === "towish") return "towish";
  // A store created by signup has no panel account here. Refuse instead of
  // falling through to Zyvor's login (and Zyvor's courier wallet).
  if (store && !isLegacyStoreId(store)) throw new Error(`No Shipmozo panel account is configured for store "${store}"`);
  return "zyvor";
}

// Which brand minted each token handed out, so webparexFetch's 401 self-heal
// and rate-limit bucket use the right account without every caller passing it.
const tokenBrand = new Map<string, PanelBrand>();

export const WEBPAREX_BASE = "https://webparex.in/public/api";
// Panel's own referer/origin — the API rejected requests missing these when
// captured live; sent as regular headers, not a CORS workaround (server-side
// call, no browser CORS involved).
export const WEBPAREX_ORIGIN = "https://panel.shipmozo.com";
export const WEBPAREX_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

// The panel's own login call — reverse-engineered from panel.shipmozo.com's
// webpack bundle (POST body {username,password,requested_from:"WEB"}, token
// at response.data[0].token), not guessed. Lets us mint a fresh Bearer JWT
// from WEBPAREX_USERNAME/WEBPAREX_PASSWORD instead of a manual DevTools
// capture every ~7 days.
const WEBPAREX_LOGIN_ENDPOINT = "/customer/login";

// Refresh this far ahead of the JWT's own exp so routine traffic never races
// expiry — tokens live ~7 days, so 24h of slack is generous relative to how
// often anything actually calls webparex.
const REFRESH_BUFFER_MS = 24 * 3600_000;
// Circuit breaker on repeated login failures (e.g. wrong password) — caller
// explicitly asked that auto-refresh never hammer the login endpoint into an
// account lockout, so a failed mint backs off for a few minutes before the
// next attempt instead of retrying on every request.
const MINT_FAILURE_COOLDOWN_MS = 5 * 60_000;

// Shared on-disk cache so the Next.js app and the standalone cron script
// (scripts/sync-zyvor.mjs, which can't import this .ts module) both see a
// token minted by either process. Same box, same filesystem (see hosting
// memory) — no DB round-trip needed. Never git-committed (see .gitignore).
function tokenCachePath(brand: PanelBrand): string {
  return path.join(process.cwd(), "prisma", PANEL_CREDS[brand].cacheFile);
}

interface PanelState { memToken: string | null; mintPromise: Promise<string> | null; lastMintFailureAt: number; lastMintFailureMsg: string }
const panelState: Record<PanelBrand, PanelState> = {
  zyvor: { memToken: null, mintPromise: null, lastMintFailureAt: 0, lastMintFailureMsg: "" },
  towish: { memToken: null, mintPromise: null, lastMintFailureAt: 0, lastMintFailureMsg: "" },
};

function readTokenCache(brand: PanelBrand): string | null {
  try {
    const raw = readFileSync(tokenCachePath(brand), "utf8");
    const parsed = JSON.parse(raw) as { token?: string };
    return parsed.token || null;
  } catch {
    return null;
  }
}

// Write-then-rename so a concurrent reader (the cron script, or a parallel
// request in this same process) never observes a half-written file.
function writeTokenCache(brand: PanelBrand, token: string): void {
  try {
    const cachePath = tokenCachePath(brand);
    const tmp = `${cachePath}.tmp`;
    writeFileSync(tmp, JSON.stringify({ token, updatedAt: new Date().toISOString() }));
    renameSync(tmp, cachePath);
  } catch (err) {
    console.error("[webparex] failed to persist refreshed token to cache file:", err instanceof Error ? err.message : err);
  }
}

// Decodes a JWT's payload without verifying the signature — we only need the
// `exp` claim to warn before the panel itself rejects an expired token with a
// generic 401. Not a substitute for handling the 401 case too (see below).
function decodeJwtExp(token: string): number | null {
  try {
    const payloadB64 = token.split(".")[1];
    const json = Buffer.from(payloadB64, "base64").toString("utf8");
    const payload = JSON.parse(json) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp : null;
  } catch {
    return null;
  }
}

// Mints a brand-new Bearer JWT from credentials. Mirrors the exact request
// panel.shipmozo.com's own login form sends (confirmed from its webpack
// bundle, not guessed): POST /customer/login?from=WEB&_t=<ms>, JSON body
// {username, password, requested_from:"WEB"}, token at data[0].token.
async function mintWebparexToken(brand: PanelBrand): Promise<string> {
  const { user: username, pass: password, userVar } = PANEL_CREDS[brand];
  if (!username || !password) {
    throw new Error(`${userVar} not set — cannot auto-mint the ${brand} panel token`);
  }
  const url = new URL(`${WEBPAREX_BASE}${WEBPAREX_LOGIN_ENDPOINT}`);
  url.searchParams.set("from", "WEB");
  url.searchParams.set("_t", String(Date.now()));
  const res = await fetch(url.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/plain, */*",
      origin: WEBPAREX_ORIGIN,
      referer: `${WEBPAREX_ORIGIN}/`,
      "user-agent": WEBPAREX_USER_AGENT,
    },
    body: JSON.stringify({ username, password, requested_from: "WEB" }),
  });
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 30;
    throw new Error(`Webparex login rate limited (retry-after ${retryAfter}s)`);
  }
  const text = await res.text();
  let json: { result?: string; message?: string; data?: Array<{ token?: string }> };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Webparex login returned non-JSON (status ${res.status}): ${text.slice(0, 200)}`);
  }
  const token = json.data?.[0]?.token;
  if (json.result !== "1" || !token) {
    throw new Error(`Webparex login failed: ${json.message || `unexpected response shape (status ${res.status})`}`);
  }
  return token;
}

// Dedupes concurrent mint attempts (a burst of parallel requests all hitting
// 401 at once should trigger exactly one login call, not one each) and backs
// off after a failure per MINT_FAILURE_COOLDOWN_MS above.
async function refreshViaLogin(brand: PanelBrand): Promise<string> {
  const st = panelState[brand];
  if (st.mintPromise) return st.mintPromise;
  if (Date.now() - st.lastMintFailureAt < MINT_FAILURE_COOLDOWN_MS) {
    throw new Error(st.lastMintFailureMsg || "Webparex login recently failed — cooling down before retrying");
  }
  st.mintPromise = (async () => {
    try {
      const token = await mintWebparexToken(brand);
      st.memToken = token;
      writeTokenCache(brand, token);
      st.lastMintFailureAt = 0;
      st.lastMintFailureMsg = "";
      return token;
    } catch (err) {
      st.lastMintFailureAt = Date.now();
      st.lastMintFailureMsg = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      st.mintPromise = null;
    }
  })();
  return st.mintPromise;
}

// Resolves a usable Bearer token: reuse a cached one if it's not within
// REFRESH_BUFFER_MS of expiry, otherwise auto-mint a fresh one. If minting
// fails (bad creds, endpoint down) but the current token is still literally
// unexpired, degrade to it and log loudly rather than crash the caller —
// only throw once there is truly nothing valid left to fall back on. Pass
// forceRefresh to skip the cache entirely (used by the 401 self-heal path).
export async function getWebparexToken(opts?: { forceRefresh?: boolean; brand?: PanelBrand }): Promise<string> {
  const brand = opts?.brand ?? (await requestPanelBrand());
  const token = await getWebparexTokenFor(brand, opts?.forceRefresh ?? false);
  tokenBrand.set(token, brand);
  return token;
}

async function getWebparexTokenFor(brand: PanelBrand, forceRefresh: boolean): Promise<string> {
  const st = panelState[brand];
  const envToken = PANEL_CREDS[brand].token ?? null;

  if (!forceRefresh) {
    const candidate = st.memToken ?? readTokenCache(brand) ?? envToken;
    if (candidate) {
      const exp = decodeJwtExp(candidate);
      const freshEnough = exp === null || exp * 1000 - Date.now() > REFRESH_BUFFER_MS;
      if (freshEnough) {
        st.memToken = candidate;
        return candidate;
      }
    }
  }

  try {
    return await refreshViaLogin(brand);
  } catch (mintErr) {
    const mintMsg = mintErr instanceof Error ? mintErr.message : String(mintErr);
    const fallback = st.memToken ?? readTokenCache(brand) ?? envToken;
    const exp = fallback ? decodeJwtExp(fallback) : null;
    const stillValid = !!fallback && (exp === null || exp * 1000 > Date.now());
    if (stillValid && fallback) {
      console.error(`[webparex:${brand}] auto-refresh failed (${mintMsg}) — falling back to existing token, expires ${exp ? new Date(exp * 1000).toISOString() : "unknown"}`);
      st.memToken = fallback;
      return fallback;
    }
    console.error(`[webparex] auto-refresh failed (${mintMsg}) and no valid fallback token available`);
    throw new Error(`Webparex token expired and auto-refresh failed: ${mintMsg}`);
  }
}

// ─── Rate limiting ──────────────────────────────────────────────────────────
// Every webparex caller (Sync Statuses, NDR list+tickets+per-order track
// burst, OFD, print-labels, cancel, wallet, cod-balance, order-management)
// funnels through webparexFetch below, so gating the actual fetch() call here
// is the single chokepoint for the whole process. The budget itself now lives
// in lib/rateLimiter.ts's shared RateLimitBucket — ONE row this app AND the
// standalone cron script (scripts/sync-zyvor.mjs, its own mirrored copy of
// this same logic) both read/write, so a cron passbook burst and an app burst
// draw from the same coordinated budget instead of two independent estimates
// that could each look fine locally while summing past webparex's real cap.
// The bucket is per brand (each panel account has its own rate limit):
// the brand comes from opts.brand or from which brand minted the token.
export const WEBPAREX_PRIORITY = PRIORITY;
const webparexLimiter = createLimiter("webparex", { maxConcurrent: 3 });

function webparexHeaders(token: string, extra?: Record<string, string>): Record<string, string> {
  return {
    accept: "application/json, text/plain, */*",
    authorization: `Bearer ${token}`,
    origin: WEBPAREX_ORIGIN,
    referer: `${WEBPAREX_ORIGIN}/`,
    "user-agent": WEBPAREX_USER_AGENT,
    ...extra,
  };
}

export type WebparexFetchOpts = {
  priority?: number; // see WEBPAREX_PRIORITY — higher runs first when the queue is backed up
  brand?: PanelBrand; // defaults to whichever brand minted `token`
  _attempt?: number; // internal: 401/INVALID_CREDENTIALS self-heal recursion guard
  _rlAttempt?: number; // internal: 429 retry counter
};

const RL_MAX_RETRIES = 4; // "rare-to-never" thanks to the queue above; this is just the safety net

// Centralized fetch + auth-failure/rate-limit detection for every webparex.in
// call. The actual network request is gated through the shared cross-process
// limiter above so no caller — in either process — can burst past the shared
// budget. 401 status AND the JSON-body {status:"INVALID_CREDENTIALS"} shape
// both mean the same thing (confirmed live) and self-heal: force a fresh
// token and retry once. 429 retries up to RL_MAX_RETRIES times with backoff
// off the server's own retry-after — should be rare now that the limiter
// paces requests, but still caught here as a safety net rather than failing
// the caller immediately.
export async function webparexFetch<T>(url: string, init: RequestInit, token: string, opts: WebparexFetchOpts = {}): Promise<T> {
  const priority = opts.priority ?? WEBPAREX_PRIORITY.NORMAL;
  const attempt = opts._attempt ?? 0;
  const rlAttempt = opts._rlAttempt ?? 0;
  const brand: PanelBrand = opts.brand ?? tokenBrand.get(token) ?? "zyvor";

  const res = await webparexLimiter.run(brand, priority, () =>
    fetch(url, { ...init, headers: webparexHeaders(token, init.headers as Record<string, string>) })
  );
  await noteRateLimitHeaders(brand, "webparex", res.headers);

  if (res.status === 401) {
    if (attempt === 0) {
      let fresh: string;
      try {
        fresh = await getWebparexToken({ forceRefresh: true, brand });
      } catch (refreshErr) {
        throw new Error(`Webparex token expired and auto-refresh failed: ${refreshErr instanceof Error ? refreshErr.message : refreshErr}`);
      }
      return webparexFetch<T>(url, init, fresh, { priority, brand, _attempt: attempt + 1, _rlAttempt: rlAttempt });
    }
    throw new Error("Webparex token expired — auto-refresh retry also failed (401 again)");
  }
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 30;
    if (rlAttempt >= RL_MAX_RETRIES) {
      const err = new Error(`Webparex rate limited (retry-after ${retryAfter}s) — gave up after ${RL_MAX_RETRIES} retries`);
      (err as Error & { rateLimited?: boolean; retryAfter?: number }).rateLimited = true;
      (err as Error & { rateLimited?: boolean; retryAfter?: number }).retryAfter = retryAfter;
      throw err;
    }
    const backoffMs = Math.min(retryAfter * 1000 * Math.pow(2, rlAttempt), 120_000);
    await new Promise((r) => setTimeout(r, backoffMs));
    return webparexFetch<T>(url, init, token, { priority, brand, _attempt: attempt, _rlAttempt: rlAttempt + 1 });
  }
  const text = await res.text();
  let json: T & { status?: string };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Webparex returned ${res.status} non-JSON — likely wrong endpoint or blocked request. Body starts: ${text.slice(0, 200)}`);
  }
  if (json.status === "INVALID_CREDENTIALS") {
    if (attempt === 0) {
      let fresh: string;
      try {
        fresh = await getWebparexToken({ forceRefresh: true, brand });
      } catch (refreshErr) {
        throw new Error(`Webparex token expired and auto-refresh failed: ${refreshErr instanceof Error ? refreshErr.message : refreshErr}`);
      }
      return webparexFetch<T>(url, init, fresh, { priority, brand, _attempt: attempt + 1, _rlAttempt: rlAttempt });
    }
    throw new Error("Webparex token expired — auto-refresh retry also failed (INVALID_CREDENTIALS again)");
  }
  return json;
}

// Kept as an alias for existing callers (sync route, order-management) — the
// multi-retry 429 backoff now lives inside webparexFetch itself.
export async function webparexFetchWithRetry<T>(url: string, init: RequestInit, token: string, opts?: WebparexFetchOpts): Promise<T> {
  return webparexFetch<T>(url, init, token, opts);
}

// webparex's activity-log `uploaded_at` (and wallet passbook `created_at`)
// is IST wall-clock text ("5 Sep 2026, 06:32 PM"), no timezone marker. Parse
// the components as IST, then subtract the 5:30 offset to get the true UTC
// instant. Mirrors scripts/sync-zyvor.mjs's parsePassbookDate (that script
// can't import this .ts module — see the token-cache comment above — so it
// keeps its own copy).
export function parseIstWebparexDatetime(s: string | null | undefined): Date | null {
  const m = /^(\d{1,2}) (\w{3}) (\d{4}), (\d{1,2}):(\d{2}) (AM|PM)$/.exec(s ?? "");
  if (!m) return null;
  const months: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  const [, day, mon, year, hourStr, min, ampm] = m;
  let hour = Number(hourStr) % 12;
  if (ampm === "PM") hour += 12;
  const utcMs = Date.UTC(Number(year), months[mon], Number(day), hour, Number(min)) - 5.5 * 3600 * 1000;
  return new Date(utcMs);
}

export function toISTDateOnly(d: Date): string {
  const ist = new Date(d.getTime() + 5.5 * 3600 * 1000);
  return ist.toISOString().slice(0, 10);
}

export function defaultDateRange(): { dateFrom: string; dateTo: string } {
  const now = new Date();
  return {
    dateTo: toISTDateOnly(now),
    dateFrom: toISTDateOnly(new Date(now.getTime() - 31 * 86400_000)),
  };
}

// Print Labels / Pick List need EVERY still-PICKUP_PENDING order captured,
// regardless of how old its order date is — a still-unpicked order from a
// few days ago must not silently vanish just because someone narrowed the
// date range for a same-day run. Confirmed live 2026-09-17: order #3165
// (placed 2026-09-16, still "pickup_scheduled" the next day, a genuine
// 3-unit multi-item order) was completely absent from BOTH pick-list
// sections when queried with dateFrom=dateTo="today" — not a classification
// bug (buildPickList's Section 1/2 rule correctly puts it in Section 2
// whenever it's in the input set at all, confirmed with a wider range), but
// an upstream exclusion: webparex's PICKUP_PENDING date param filters rows
// by ORDER date, so a straggler placed before dateFrom never even reaches
// the classification step. Callers may still WIDEN the window (an explicit
// dateFrom earlier than the 31-day floor is honored as-is), but can never
// accidentally narrow past it — dateTo is untouched, so scoping the far end
// of the range (e.g. "up to yesterday") still works normally.
export function floorDateFrom(dateFrom: string | undefined): string {
  const defaults = defaultDateRange();
  if (!dateFrom) return defaults.dateFrom;
  return dateFrom < defaults.dateFrom ? dateFrom : defaults.dateFrom;
}
