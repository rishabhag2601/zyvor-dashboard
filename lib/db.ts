import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import path from "node:path";
import type { StoreId } from "./stores";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyPrismaClient = any;

const CONNECTION_ERROR_CODES = new Set(["P1001", "P1002", "P1008", "P1017"]);
const CONNECTION_ERROR_PATTERNS = [
  "SocketTimeout",
  "DriverAdapterError",
  "ECONNRESET",
  "ETIMEDOUT",
  "connection closed",
  "connection terminated",
];

function isConnectionError(err: unknown): boolean {
  const e = err as { code?: string; message?: string; name?: string; cause?: unknown } | undefined;
  if (!e) return false;
  if (e.code && CONNECTION_ERROR_CODES.has(e.code)) return true;
  const cause = e.cause as { name?: string; message?: string } | undefined;
  const haystack = `${e.name ?? ""} ${e.message ?? ""} ${cause?.name ?? ""} ${cause?.message ?? ""}`;
  return CONNECTION_ERROR_PATTERNS.some((p) => haystack.includes(p));
}

const HEALTH_CHECK_INTERVAL_MS = 5 * 60 * 1000;
const HEALTH_CHECK_TIMEOUT_MS = 5000;
const PROACTIVE_RECYCLE_INTERVAL_MS = 4 * 60 * 60 * 1000;

// Wraps a libsql-backed PrismaClient so a wedged connection self-heals instead of
// hanging every request until someone manually restarts the process. Root cause of
// the 2026-08-20 outage (every query timing out with P1008/SocketTimeout after ~21h
// uptime, on a connection that was otherwise idle-healthy — a fresh connection to the
// same file worked instantly) was never pinned down; a concurrency-load test ruled out
// query-queue exhaustion. This assumes it can recur and recovers without a human.
class ResilientClient {
  private label: string;
  private factory: () => PrismaClient;
  private client: PrismaClient;
  // Resolves once journal_mode/busy_timeout are confirmed applied on the
  // CURRENT `client` — every query awaits this first (see callWithRetry).
  // Without this gate, a query issued right after construction/recycle could
  // run on a connection whose busy_timeout is still 0 (default), racing a
  // concurrent cron write and throwing SQLITE_BUSY instantly instead of
  // waiting — this was live-confirmed 2026-09-14 (NDR list fatal errors
  // immediately following a "[db:zyvor] recycling connection" log line).
  private ready: Promise<void>;
  public readonly proxy: PrismaClient;

  constructor(label: string, factory: () => PrismaClient) {
    this.label = label;
    this.factory = factory;
    this.client = factory();
    this.ready = applyPragmasWithRetry(this.client, label);
    this.proxy = this.buildProxy([]) as PrismaClient;
    this.startTimers();
  }

  private buildProxy(callPath: (string | symbol)[]): AnyPrismaClient {
    const self = this;
    return new Proxy(function () {}, {
      get(_target, prop) {
        if (prop === "then" || typeof prop === "symbol") return undefined;
        return self.buildProxy([...callPath, prop]);
      },
      apply(_target, _thisArg, args) {
        return self.callWithRetry(callPath, args);
      },
    });
  }

  private async invoke(client: PrismaClient, callPath: (string | symbol)[], args: unknown[]) {
    let parent: AnyPrismaClient = client;
    let obj: AnyPrismaClient = client;
    for (const key of callPath) {
      parent = obj;
      obj = obj[key];
    }
    if (typeof obj !== "function") {
      throw new Error(`[db:${this.label}] proxy path not callable: ${callPath.join(".")}`);
    }
    return obj.apply(parent, args);
  }

  private async callWithRetry(callPath: (string | symbol)[], args: unknown[]) {
    await this.ready;
    try {
      return await this.invoke(this.client, callPath, args);
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      const pathStr = callPath.join(".");
      console.error(`[db:${this.label}] connection error on ${pathStr}, recycling: ${(err as Error).message}`);
      this.recycle(`query-error:${pathStr}`);
      await this.ready;
      try {
        return await this.invoke(this.client, callPath, args);
      } catch (err2) {
        if (isConnectionError(err2)) {
          throw new Error(
            `[db:${this.label}] DB unreachable after connection recycle (${pathStr}): ${(err2 as Error).message}`,
            { cause: err2 },
          );
        }
        throw err2;
      }
    }
  }

  recycle(reason: string) {
    const old = this.client;
    console.error(`[db:${this.label}] recycling connection (${reason})`);
    const next = this.factory();
    this.client = next;
    this.ready = applyPragmasWithRetry(next, this.label);
    Promise.race([old.$disconnect(), new Promise((resolve) => setTimeout(resolve, 2000))]).catch(() => {
      // best-effort — old connection may already be dead
    });
  }

  private async healthCheck() {
    const timeout = new Promise((_, reject) =>
      setTimeout(() => reject(new Error("health-check timeout")), HEALTH_CHECK_TIMEOUT_MS),
    );
    try {
      await Promise.race([this.client.$queryRawUnsafe("SELECT 1"), timeout]);
    } catch (err) {
      console.error(`[db:${this.label}] health check failed: ${(err as Error).message}`);
      this.recycle("health-check-failed");
    }
  }

  private startTimers() {
    setInterval(() => {
      this.healthCheck().catch(() => {});
    }, HEALTH_CHECK_INTERVAL_MS).unref();
    setInterval(() => {
      this.recycle("proactive-age-limit");
    }, PROACTIVE_RECYCLE_INTERVAL_MS).unref();
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __prismaMain: ResilientClient | undefined;
  // eslint-disable-next-line no-var
  var __prismaZyvor: ResilientClient | undefined;
  var __prismaTowish: ResilientClient | undefined;
}

// WAL mode + busy_timeout — the fix for SQLITE_BUSY crashes when the app and
// the standalone cron scripts (scripts/sync-zyvor.mjs, meta-sync-zyvor.mjs)
// write to the same zyvor.db file concurrently. WAL lets readers proceed
// during a write; busy_timeout makes a blocked writer WAIT up to the timeout
// instead of throwing SQLITE_BUSY immediately. journal_mode is persisted in
// the DB file itself once set, but busy_timeout is per-connection — so this
// must run on every new connection, including recycles (see ResilientClient
// above), not just once at boot.
const SQLITE_BUSY_TIMEOUT_MS = 5000;

const PRAGMA_RETRY_ATTEMPTS = 5;
const PRAGMA_RETRY_DELAY_MS = 200;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// Retries instead of a single try/catch-and-give-up: setting busy_timeout
// itself can transiently hit SQLITE_BUSY on a brand-new connection if a
// writer holds the file lock at that exact instant, and giving up on the
// first attempt used to leave busy_timeout stuck at its default (0) for the
// connection's entire lifetime — every subsequent query racing a writer
// would then throw SQLITE_BUSY immediately instead of waiting.
async function applyPragmasWithRetry(client: PrismaClient, label: string): Promise<void> {
  for (let attempt = 1; attempt <= PRAGMA_RETRY_ATTEMPTS; attempt++) {
    try {
      await client.$executeRawUnsafe("PRAGMA journal_mode=WAL;");
      await client.$executeRawUnsafe(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
      return;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (attempt === PRAGMA_RETRY_ATTEMPTS) {
        console.error(`[db:${label}] failed to apply PRAGMAs (journal_mode/busy_timeout) after ${attempt} attempts:`, message);
        return;
      }
      console.error(`[db:${label}] PRAGMA attempt ${attempt}/${PRAGMA_RETRY_ATTEMPTS} failed, retrying:`, message);
      await sleep(PRAGMA_RETRY_DELAY_MS);
    }
  }
}

// Pragma application is the caller's job (ResilientClient's constructor/
// recycle awaits it via `this.ready` before any query runs) — this just
// builds the raw client, no fire-and-forget side effect.
function createPrismaClient(dbPath: string): PrismaClient {
  const adapter = new PrismaLibSql({ url: `file:${dbPath}` });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new PrismaClient({ adapter } as any);
}

function createMainResilientClient(): ResilientClient {
  const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
  return new ResilientClient("main", () => createPrismaClient(dbPath));
}

function createZyvorResilientClient(): ResilientClient {
  const dbPath = process.env.ZYVOR_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "zyvor.db");
  return new ResilientClient("zyvor", () => createPrismaClient(dbPath));
}

// Towish's business data gets its own file too (2026-09-25, same isolation as
// Zyvor — see prisma/split-towish-db.js). dev.db keeps Shukham plus the shared
// tables (Setting, WorkNote, ...).
function createTowishResilientClient(): ResilientClient {
  const dbPath = process.env.TOWISH_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "towish.db");
  return new ResilientClient("towish", () => createPrismaClient(dbPath));
}

const mainResilient: ResilientClient =
  globalThis.__prismaMain ?? (globalThis.__prismaMain = createMainResilientClient());

const zyvorResilient: ResilientClient =
  globalThis.__prismaZyvor ?? (globalThis.__prismaZyvor = createZyvorResilientClient());

const towishResilient: ResilientClient =
  globalThis.__prismaTowish ?? (globalThis.__prismaTowish = createTowishResilientClient());

// Shared DB — shukham, and brand-agnostic tables (Setting, MetaAdvisorMessage, WorkNote)
// live here regardless of active brand. See lib/settingsServer.ts for why Setting
// can't be brand-routed: it mixes global keys with "<brand>:key" prefixed rows.
export const mainDb: PrismaClient = mainResilient.proxy;

const zyvorDb: PrismaClient = zyvorResilient.proxy;
const towishDb: PrismaClient = towishResilient.proxy;

// Zyvor's and Towish's business data (orders, shipments, costs, metrics, ...)
// each live in their own DB file for hard isolation — see
// prisma/split-zyvor-db.js and prisma/split-towish-db.js. Shukham stays in dev.db.
export function getDb(brand: StoreId): PrismaClient {
  if (brand === "zyvor") return zyvorDb;
  if (brand === "towish") return towishDb;
  return mainDb;
}

export { brandDbPath } from "./dbPaths";
