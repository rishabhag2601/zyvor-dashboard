// Towish's own client for webparex.in — the internal Shipmozo panel API used
// for the public track.towish.in order-tracking page. Deliberately a
// standalone copy of app/api/shipmozo/webparex-client.ts's auth/refresh
// logic rather than an import: that file is single-tenant today (hardcoded
// WEBPAREX_BRAND = "zyvor", one global WEBPAREX_TOKEN/creds) and backs
// Zyvor's dashboard NDR/OFD/print-labels features. Towish gets its own
// credentials (seller sub 54797, vs Zyvor's 55063), its own on-disk token
// cache file, and its own failure/cooldown state — so a bad Towish
// credential, a webparex-side hiccup on Towish's account, or a future change
// to Zyvor's file can never affect the other brand's tracking page.
//
// The panel API surface itself (login endpoint, track-order shape, 401/
// INVALID_CREDENTIALS self-heal, rate-limit headers) is the same host/
// contract Zyvor already confirmed live — see that file's history — so this
// mirrors its logic exactly rather than re-discovering it.
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import { createLimiter, noteRateLimitHeaders, PRIORITY } from "./rateLimiter";
import type { StoreId } from "./stores";

export const WEBPAREX_BASE = "https://webparex.in/public/api";
export const WEBPAREX_ORIGIN = "https://panel.shipmozo.com";
export const WEBPAREX_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
export const WEBPAREX_TRACK_ENDPOINT = "/customer/track-order";

const WEBPAREX_LOGIN_ENDPOINT = "/customer/login";

const REFRESH_BUFFER_MS = 24 * 3600_000;
const MINT_FAILURE_COOLDOWN_MS = 5 * 60_000;

// Separate cache file from Zyvor's prisma/webparex-token.json — never shared.
const TOKEN_CACHE_PATH = path.join(process.cwd(), "prisma", "webparex-token-towish.json");

let memToken: string | null = null;
let mintPromise: Promise<string> | null = null;
let lastMintFailureAt = 0;
let lastMintFailureMsg = "";

function readTokenCache(): string | null {
  try {
    const raw = readFileSync(TOKEN_CACHE_PATH, "utf8");
    const parsed = JSON.parse(raw) as { token?: string };
    return parsed.token || null;
  } catch {
    return null;
  }
}

function writeTokenCache(token: string): void {
  try {
    const tmp = `${TOKEN_CACHE_PATH}.tmp`;
    writeFileSync(tmp, JSON.stringify({ token, updatedAt: new Date().toISOString() }));
    renameSync(tmp, TOKEN_CACHE_PATH);
  } catch (err) {
    console.error("[webparex-towish] failed to persist refreshed token to cache file:", err instanceof Error ? err.message : err);
  }
}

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

// Mints a fresh Bearer JWT from TOWISH_WEBPAREX_USERNAME/PASSWORD — same
// request shape as Zyvor's mintWebparexToken (confirmed live for that
// account), just Towish's own credentials (seller sub 54797) and never
// falling back to Zyvor's env vars.
async function mintWebparexToken(): Promise<string> {
  const username = process.env.TOWISH_WEBPAREX_USERNAME;
  const password = process.env.TOWISH_WEBPAREX_PASSWORD;
  if (!username || !password) {
    throw new Error("TOWISH_WEBPAREX_USERNAME/TOWISH_WEBPAREX_PASSWORD not set — cannot auto-mint token (set both, or supply TOWISH_WEBPAREX_TOKEN manually as an emergency override)");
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
    throw new Error(`Webparex (Towish) login rate limited (retry-after ${retryAfter}s)`);
  }
  const text = await res.text();
  let json: { result?: string; message?: string; data?: Array<{ token?: string }> };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Webparex (Towish) login returned non-JSON (status ${res.status}): ${text.slice(0, 200)}`);
  }
  const token = json.data?.[0]?.token;
  if (json.result !== "1" || !token) {
    throw new Error(`Webparex (Towish) login failed: ${json.message || `unexpected response shape (status ${res.status})`}`);
  }
  return token;
}

async function refreshViaLogin(): Promise<string> {
  if (mintPromise) return mintPromise;
  if (Date.now() - lastMintFailureAt < MINT_FAILURE_COOLDOWN_MS) {
    throw new Error(lastMintFailureMsg || "Webparex (Towish) login recently failed — cooling down before retrying");
  }
  mintPromise = (async () => {
    try {
      const token = await mintWebparexToken();
      memToken = token;
      writeTokenCache(token);
      lastMintFailureAt = 0;
      lastMintFailureMsg = "";
      return token;
    } catch (err) {
      lastMintFailureAt = Date.now();
      lastMintFailureMsg = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      mintPromise = null;
    }
  })();
  return mintPromise;
}

// Resolves a usable Bearer token for Towish's webparex account: reuse a
// cached one if it's not within REFRESH_BUFFER_MS of expiry, otherwise
// auto-mint. Degrades to an expired-but-still-technically-valid fallback
// rather than throwing outright if a fresh mint fails, same policy as
// Zyvor's client. TOWISH_WEBPAREX_TOKEN is an emergency manual override
// (e.g. to get the page working before TOWISH_WEBPAREX_USERNAME/PASSWORD
// are configured) — used as a last-resort candidate/fallback, never
// required.
export async function getTowishWebparexToken(opts?: { forceRefresh?: boolean }): Promise<string> {
  const forceRefresh = opts?.forceRefresh ?? false;

  if (!forceRefresh) {
    const candidate = memToken ?? readTokenCache() ?? process.env.TOWISH_WEBPAREX_TOKEN ?? null;
    if (candidate) {
      const exp = decodeJwtExp(candidate);
      const freshEnough = exp === null || exp * 1000 - Date.now() > REFRESH_BUFFER_MS;
      if (freshEnough) {
        memToken = candidate;
        return candidate;
      }
    }
  }

  try {
    return await refreshViaLogin();
  } catch (mintErr) {
    const mintMsg = mintErr instanceof Error ? mintErr.message : String(mintErr);
    const fallback = memToken ?? readTokenCache() ?? process.env.TOWISH_WEBPAREX_TOKEN ?? null;
    const exp = fallback ? decodeJwtExp(fallback) : null;
    const stillValid = !!fallback && (exp === null || exp * 1000 > Date.now());
    if (stillValid && fallback) {
      console.error(`[webparex-towish] auto-refresh failed (${mintMsg}) — falling back to existing token, expires ${exp ? new Date(exp * 1000).toISOString() : "unknown"}`);
      memToken = fallback;
      return fallback;
    }
    console.error(`[webparex-towish] auto-refresh failed (${mintMsg}) and no valid fallback token available`);
    throw new Error(`Webparex (Towish) token expired and auto-refresh failed: ${mintMsg}`);
  }
}

// ─── Rate limiting ──────────────────────────────────────────────────────────
// Reuses lib/rateLimiter.ts's shared cross-process bucket infra (the same
// "webparex" api bucket Zyvor's client draws from) — but that bucket is keyed
// per-(brand, api) in the DB and per-brand in the in-process queue (see
// createLimiter's own comment: "a busy zyvor queue must never delay a towish
// job... they draw from entirely separate shared buckets anyway"), so calling
// it with brand="towish" here can never contend with or be throttled by
// Zyvor's webparex traffic. This is generic multi-brand infra, not
// Zyvor-owned code — reusing it isn't "mixing into Zyvor's tracking code".
export const WEBPAREX_PRIORITY = PRIORITY;
const WEBPAREX_BRAND: StoreId = "towish";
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
  priority?: number;
  _attempt?: number;
  _rlAttempt?: number;
};

const RL_MAX_RETRIES = 4;

export async function towishWebparexFetch<T>(url: string, init: RequestInit, token: string, opts: WebparexFetchOpts = {}): Promise<T> {
  const priority = opts.priority ?? WEBPAREX_PRIORITY.NORMAL;
  const attempt = opts._attempt ?? 0;
  const rlAttempt = opts._rlAttempt ?? 0;

  const res = await webparexLimiter.run(WEBPAREX_BRAND, priority, () =>
    fetch(url, { ...init, headers: webparexHeaders(token, init.headers as Record<string, string>) })
  );
  await noteRateLimitHeaders(WEBPAREX_BRAND, "webparex", res.headers);

  if (res.status === 401) {
    if (attempt === 0) {
      let fresh: string;
      try {
        fresh = await getTowishWebparexToken({ forceRefresh: true });
      } catch (refreshErr) {
        throw new Error(`Webparex (Towish) token expired and auto-refresh failed: ${refreshErr instanceof Error ? refreshErr.message : refreshErr}`);
      }
      return towishWebparexFetch<T>(url, init, fresh, { priority, _attempt: attempt + 1, _rlAttempt: rlAttempt });
    }
    throw new Error("Webparex (Towish) token expired — auto-refresh retry also failed (401 again)");
  }
  if (res.status === 429) {
    const retryAfter = Number(res.headers.get("retry-after")) || 30;
    if (rlAttempt >= RL_MAX_RETRIES) {
      const err = new Error(`Webparex (Towish) rate limited (retry-after ${retryAfter}s) — gave up after ${RL_MAX_RETRIES} retries`);
      (err as Error & { rateLimited?: boolean; retryAfter?: number }).rateLimited = true;
      (err as Error & { rateLimited?: boolean; retryAfter?: number }).retryAfter = retryAfter;
      throw err;
    }
    const backoffMs = Math.min(retryAfter * 1000 * Math.pow(2, rlAttempt), 120_000);
    await new Promise((r) => setTimeout(r, backoffMs));
    return towishWebparexFetch<T>(url, init, token, { priority, _attempt: attempt, _rlAttempt: rlAttempt + 1 });
  }
  const text = await res.text();
  let json: T & { status?: string };
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Webparex (Towish) returned ${res.status} non-JSON — likely wrong endpoint or blocked request. Body starts: ${text.slice(0, 200)}`);
  }
  if (json.status === "INVALID_CREDENTIALS") {
    if (attempt === 0) {
      let fresh: string;
      try {
        fresh = await getTowishWebparexToken({ forceRefresh: true });
      } catch (refreshErr) {
        throw new Error(`Webparex (Towish) token expired and auto-refresh failed: ${refreshErr instanceof Error ? refreshErr.message : refreshErr}`);
      }
      return towishWebparexFetch<T>(url, init, fresh, { priority, _attempt: attempt + 1, _rlAttempt: rlAttempt });
    }
    throw new Error("Webparex (Towish) token expired — auto-refresh retry also failed (INVALID_CREDENTIALS again)");
  }
  return json;
}

export function isTowishWebparexConfigured(): boolean {
  return !!(process.env.TOWISH_WEBPAREX_TOKEN || (process.env.TOWISH_WEBPAREX_USERNAME && process.env.TOWISH_WEBPAREX_PASSWORD));
}
