// Shared cross-process rate limiter for external APIs whose budget is tied to
// a credential, not a process. Root problem this replaces: the Next.js app
// and the standalone cron scripts (scripts/sync-zyvor.mjs) each paced their
// own webparex.in / shipping-api.com traffic independently — neither saw the
// other's consumption, so a cron burst and an app burst could each stay under
// their own local ceiling while still summing past the real server-side cap.
//
// Design: ONE row per (brand, api) in RateLimitBucket (see schema.prisma),
// read/written by both processes via a single atomic SQL UPDATE — SQLite
// serializes writers at the file level (WAL + busy_timeout, same as the rest
// of this app's shared-DB writes), so the claim below is race-free across
// processes without needing an explicit multi-statement transaction. State is
// a leaky bucket: tokens refill smoothly at refillPerSec (not a fixed-window
// reset), so traffic is paced continuously instead of firing in a burst then
// going idle until the window rolls over.
//
// Priority tiers are GLOBAL (shared across app + cron), enforced as a reserve
// floor per tier: HIGH (interactive: cancel/assign/label/user-tracking) may
// drain the bucket to zero; NORMAL (NDR/OFD/manual refresh) refuses to spend
// the last `reserveFraction.NORMAL` of capacity; LOW (background sync/
// passbook/reconcile — this is what the cron mostly is) refuses to spend the
// last `reserveFraction.LOW` (larger) share. So a big LOW-tier background
// burst self-throttles well before the budget is exhausted, leaving headroom
// an interactive HIGH action can always claim immediately rather than queuing
// behind it.
//
// This is the ONLY canonical implementation — the standalone cron
// (scripts/sync-zyvor.mjs, plain .mjs, can't import this .ts module) mirrors
// the exact same SQL/constants by hand, same pattern already established for
// the webparex token cache in that file. Keep the two in sync by hand.
import { createClient, type Client } from "@libsql/client";
import path from "node:path";
import type { StoreId } from "./stores";

export const PRIORITY = { LOW: -5, NORMAL: 0, HIGH: 10 } as const;

export type RateLimitApi = "webparex" | "shipping_api_v1";

interface ApiPolicy {
  // Both the refill ceiling and the burst ceiling — a "small burst" limiter,
  // not "steady rate only".
  capacity: number;
  refillPerSec: number;
  // Fraction of `capacity` this tier refuses to spend into (HIGH has none —
  // omitted means 0). Keeps a floor reserved for busier tiers.
  reserveFraction: Partial<Record<"NORMAL" | "LOW", number>>;
}

// Observed caps (live x-ratelimit-* headers, confirmed 2026-08-15 — see
// webparex-client.ts / scripts/sync-zyvor.mjs history):
//  - webparex.in: ~240 req per rolling 60s window
//  - shipping-api.com v1: ~500 req per rolling window, worst-observed length
//    ~24s (Shipmozo's window boundary isn't documented; use the stricter end)
// Both trimmed ~20% below the observed cap for headroom.
export const POLICIES: Record<RateLimitApi, ApiPolicy> = {
  webparex: {
    capacity: 190, // 240 * 0.8 = 192, rounded down
    refillPerSec: 190 / 60,
    reserveFraction: { NORMAL: 0.15, LOW: 0.35 },
  },
  shipping_api_v1: {
    capacity: 400, // 500 * 0.8 = 400
    refillPerSec: 400 / 24,
    reserveFraction: { NORMAL: 0.15, LOW: 0.35 },
  },
};

function priorityTier(priority: number): "HIGH" | "NORMAL" | "LOW" {
  if (priority >= PRIORITY.HIGH) return "HIGH";
  if (priority <= PRIORITY.LOW) return "LOW";
  return "NORMAL";
}

function reserveFloor(policy: ApiPolicy, priority: number): number {
  const tier = priorityTier(priority);
  if (tier === "HIGH") return 0;
  return policy.capacity * (policy.reserveFraction[tier] ?? 0);
}

// Same per-brand DB file resolution as lib/db.ts, but via a direct libsql
// client (bypassing Prisma's query builder) — same reason as
// lib/dailyMetric.ts: Prisma 7 + the libsql adapter doesn't reliably support
// the single-statement atomic UPDATE this needs. busy_timeout is set
// explicitly (mirrors lib/db.ts's applyPragmas) — without it, two processes
// (this app + the cron) both claiming at once hit SQLITE_BUSY immediately
// instead of one waiting briefly for the other's write to finish; caught
// live by a concurrency test while verifying this exact cross-process path.
const BUSY_TIMEOUT_MS = 5000;
const clientCache = new Map<StoreId, Promise<Client>>();
function getLibsqlClient(brand: StoreId): Promise<Client> {
  let clientPromise = clientCache.get(brand);
  if (!clientPromise) {
    const dbPath = brand === "zyvor"
      ? (process.env.ZYVOR_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "zyvor.db"))
      : (process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db"));
    clientPromise = (async () => {
      const client = createClient({ url: `file:${dbPath}` });
      await client.execute(`PRAGMA busy_timeout=${BUSY_TIMEOUT_MS};`);
      return client;
    })();
    clientCache.set(brand, clientPromise);
  }
  return clientPromise;
}

function nowEpoch(): number {
  return Date.now() / 1000;
}

async function ensureRow(client: Client, id: string, capacity: number): Promise<void> {
  await client.execute({
    sql: `INSERT INTO RateLimitBucket (id, tokens, lastRefillEpoch, updatedAt) VALUES (?, ?, ?, CURRENT_TIMESTAMP)
          ON CONFLICT(id) DO NOTHING`,
    args: [id, capacity, nowEpoch()],
  });
}

// Single atomic claim: refill-then-spend, all inside one UPDATE so no two
// processes can both read "1 token left" and both spend it. WHERE re-checks
// the SAME computed post-refill value the SET uses (standard SQL: every
// expression in one UPDATE reads pre-update column values), so a failed
// claim leaves the row untouched — the next attempt (from either process)
// just recomputes elapsed time from the same stale lastRefillEpoch, so no
// refill progress is lost by a failed attempt.
async function tryClaim(brand: StoreId, api: RateLimitApi, priority: number): Promise<boolean> {
  const policy = POLICIES[api];
  const id = `${brand}:${api}`;
  const client = await getLibsqlClient(brand);
  await ensureRow(client, id, policy.capacity);
  const now = nowEpoch();
  const floor = reserveFloor(policy, priority);
  const res = await client.execute({
    sql: `UPDATE RateLimitBucket
          SET tokens = (MIN(?, tokens + MAX(0, ? - lastRefillEpoch) * ?)) - 1,
              lastRefillEpoch = ?
          WHERE id = ?
            AND (cooldownUntilEpoch IS NULL OR ? >= cooldownUntilEpoch)
            AND (MIN(?, tokens + MAX(0, ? - lastRefillEpoch) * ?)) - 1 >= ?
          RETURNING tokens`,
    args: [policy.capacity, now, policy.refillPerSec, now, id, now, policy.capacity, now, policy.refillPerSec, floor],
  });
  return res.rows.length > 0;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// Blocks until a token is available (respecting this priority's reserve
// floor) or forever-polls at a cheap local-SQLite cadence — there's no
// network cost to a failed attempt, only a file read, so short polling is
// fine and keeps latency low once a token frees up.
async function acquireToken(brand: StoreId, api: RateLimitApi, priority: number): Promise<void> {
  const policy = POLICIES[api];
  for (;;) {
    if (await tryClaim(brand, api, priority)) return;
    const waitMs = Math.min(1000, Math.max(50, Math.round((1 / policy.refillPerSec) * 1000)));
    await sleep(waitMs);
  }
}

// Reacts to the server's OWN rate-limit headers instead of trusting only our
// local estimate — closes the gap where some other untracked traffic against
// the same credential (a manual DevTools session, a retry we didn't count)
// has already eaten into the real budget. On 429, cooldownUntilEpoch is a
// hard stop honored by BOTH processes on their next claim attempt. On a low
// x-ratelimit-remaining, tokens are pulled DOWN to match (never pushed up) —
// defensive sync, not an alternate source of tokens.
export async function noteRateLimitHeaders(brand: StoreId, api: RateLimitApi, headers: Headers): Promise<void> {
  const policy = POLICIES[api];
  const id = `${brand}:${api}`;
  const client = await getLibsqlClient(brand);
  const now = nowEpoch();

  const retryAfterRaw = headers.get("retry-after");
  const retryAfter = retryAfterRaw ? Number(retryAfterRaw) : NaN;
  if (Number.isFinite(retryAfter) && retryAfter > 0) {
    const cooldownUntil = now + retryAfter;
    await client.execute({
      sql: `UPDATE RateLimitBucket SET cooldownUntilEpoch = ?
            WHERE id = ? AND (cooldownUntilEpoch IS NULL OR ? > cooldownUntilEpoch)`,
      args: [cooldownUntil, id, cooldownUntil],
    });
  }

  const remainingRaw = headers.get("x-ratelimit-remaining");
  const remaining = remainingRaw ? Number(remainingRaw) : NaN;
  if (Number.isFinite(remaining) && remaining < policy.capacity * 0.15) {
    await ensureRow(client, id, policy.capacity);
    await client.execute({
      sql: `UPDATE RateLimitBucket
            SET tokens = MIN(MIN(?, tokens + MAX(0, ? - lastRefillEpoch) * ?), ?),
                lastRefillEpoch = ?
            WHERE id = ?`,
      args: [policy.capacity, now, policy.refillPerSec, remaining, now, id],
    });
  }
}

export interface Limiter {
  run<T>(brand: StoreId, priority: number, task: () => Promise<T>): Promise<T>;
}

// Per-process local concurrency cap + priority-ordered local queue, layered
// on top of the shared budget above. The shared claim handles "how many
// requests per second, coordinated across processes"; this handles "don't
// open more than N simultaneous connections from THIS process" (protects
// against a thundering-herd of parallel handshakes even when the token
// budget would technically allow it) and "if two local jobs are both ready,
// run the higher-priority one first" (the one thing a cross-process token
// count can't arbitrate on its own).
export function createLimiter(api: RateLimitApi, opts?: { maxConcurrent?: number }): Limiter {
  const maxConcurrent = opts?.maxConcurrent ?? 3;
  // Keyed per-brand — a busy zyvor queue must never delay a towish job in the
  // same process; they draw from entirely separate shared buckets anyway.
  const perBrand = new Map<StoreId, { active: number; draining: boolean; queue: { priority: number; run: () => void }[] }>();

  function stateFor(brand: StoreId) {
    let s = perBrand.get(brand);
    if (!s) { s = { active: 0, draining: false, queue: [] }; perBrand.set(brand, s); }
    return s;
  }

  async function drain(brand: StoreId): Promise<void> {
    const s = stateFor(brand);
    if (s.draining) return;
    s.draining = true;
    try {
      while (s.queue.length) {
        if (s.active >= maxConcurrent) { await sleep(30); continue; }
        s.queue.sort((a, b) => b.priority - a.priority);
        const job = s.queue.shift()!;
        s.active++;
        // acquireToken blocks (polling the shared bucket) — deliberately
        // NOT awaited here so it doesn't hold up the drain loop from
        // starting other jobs once concurrency allows; job.run() awaits it
        // itself before the network call.
        job.run();
      }
    } finally {
      s.draining = false;
    }
  }

  return {
    run<T>(brand: StoreId, priority: number, task: () => Promise<T>): Promise<T> {
      const s = stateFor(brand);
      return new Promise<T>((resolve, reject) => {
        s.queue.push({
          priority,
          run: () => {
            (async () => {
              await acquireToken(brand, api, priority);
              return task();
            })().then(resolve, reject).finally(() => { s.active--; });
          },
        });
        void drain(brand);
      });
    },
  };
}
