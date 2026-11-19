import { PrismaClient } from "@prisma/client";
import { PrismaLibSql } from "@prisma/adapter-libsql";
import path from "node:path";
import type { StoreId } from "./stores";
import { brandDbPath, isProvisionedStoreDb } from "./dbPaths";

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

  private timers: NodeJS.Timeout[] = [];

  private startTimers() {
    this.timers.push(
      setInterval(() => {
        this.healthCheck().catch(() => {});
      }, HEALTH_CHECK_INTERVAL_MS).unref(),
      setInterval(() => {
        this.recycle("proactive-age-limit");
      }, PROACTIVE_RECYCLE_INTERVAL_MS).unref(),
    );
  }

  // Stops the timers (a health check would re-create a deleted file) and
  // closes the connection. Only for signup stores' clients (closeStoreDb).
  async close(): Promise<void> {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await this.client.$disconnect().catch(() => {});
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __prismaMain: ResilientClient | undefined;
  // eslint-disable-next-line no-var
  var __prismaZyvor: ResilientClient | undefined;
  var __prismaTowish: ResilientClient | undefined;
  // eslint-disable-next-line no-var
  var __prismaStores: Map<string, ResilientClient> | undefined;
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

// Guards around @libsql/client's local-file transactions, added after the
// 2026-09-26 outage (zyvor.db write-locked ~10:58-11:44 UTC; every cron and
// dashboard write failed, and 5 NDR AI calls were dialled but never recorded).
// Two driver behaviours caused it:
//  1. client.transaction() hands the client's current connection to the
//     transaction and opens a NEW connection for later queries. That new
//     connection has busy_timeout 0 (@libsql/client passes no timeout), so
//     after the first transaction the PRAGMA from applyPragmasWithRetry is
//     gone and contended writes fail instantly with SQLITE_BUSY.
//  2. A transaction whose COMMIT fails, or that Prisma gives up on
//     ("Transaction already closed: A rollback cannot be executed on a
//     committed transaction", P2028), is never rolled back. Its connection
//     keeps the write lock until garbage collection closes it.
// So: re-apply busy_timeout after every hand-off, roll back when COMMIT
// fails, and force-roll-back any transaction still open after
// TX_MAX_OPEN_MS (implicit Prisma transactions finish in milliseconds; the
// longest wait inside one is busy_timeout).
const TX_MAX_OPEN_MS = 30_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LibSqlTx = any;
const openTransactions = new Map<LibSqlTx, { label: string; openedAt: number }>();

function closeTransaction(tx: LibSqlTx) {
  openTransactions.delete(tx);
  try {
    tx.close(); // ROLLBACK if the transaction is still open; no-op otherwise
  } catch (err) {
    console.error(`[db] rollback of an abandoned transaction failed: ${(err as Error).message}`);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [tx, info] of openTransactions) {
    if (tx.closed) {
      openTransactions.delete(tx);
    } else if (now - info.openedAt > TX_MAX_OPEN_MS) {
      console.error(`[db:${info.label}] transaction open for ${Math.round((now - info.openedAt) / 1000)}s — rolling back to release the write lock`);
      closeTransaction(tx);
    }
  }
}, 5_000).unref();

function guardTransaction(tx: LibSqlTx, label: string): LibSqlTx {
  openTransactions.set(tx, { label, openedAt: Date.now() });
  return new Proxy(tx, {
    get(target, prop) {
      if (prop === "commit") {
        return async () => {
          try {
            await target.commit();
            openTransactions.delete(target);
          } catch (err) {
            closeTransaction(target);
            throw err;
          }
        };
      }
      if (prop === "rollback") {
        return async () => {
          try {
            await target.rollback();
          } finally {
            closeTransaction(target);
          }
        };
      }
      const value = target[prop];
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

class GuardedPrismaLibSql extends PrismaLibSql {
  constructor(config: { url: string }, private label: string) {
    super(config);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  createClient(config: any): any {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inner: any = super.createClient(config);
    const label = this.label;
    const pragma = `PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`;
    return new Proxy(inner, {
      get(target, prop) {
        if (prop === "transaction") {
          return async (mode?: string) => {
            const tx = await target.transaction(mode);
            await target.execute(pragma); // opens the client's new connection with a busy timeout
            return guardTransaction(tx, label);
          };
        }
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
}

// Pragma application is the caller's job (ResilientClient's constructor/
// recycle awaits it via `this.ready` before any query runs) — this just
// builds the raw client, no fire-and-forget side effect. `Client` is the
// generated client class: the brand schema's PrismaClient by default, the
// platform schema's for lib/platformDb.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function createPrismaClient(dbPath: string, Client: any = PrismaClient): PrismaClient {
  const adapter = new GuardedPrismaLibSql({ url: `file:${dbPath}` }, path.basename(dbPath, ".db"));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return new Client({ adapter } as any);
}

// Same self-healing wrapper the brand DBs use, for another generated client
// (lib/platformDb.ts). Caller caches the result on globalThis.
export function openResilientClient<T>(label: string, factory: () => T): T {
  return new ResilientClient(label, factory as unknown as () => PrismaClient).proxy as unknown as T;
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

// Stores created by self-serve signup (2026-11) each get prisma/stores/<id>.db,
// opened on first use and cached for the life of the process.
const storeClients: Map<string, ResilientClient> =
  globalThis.__prismaStores ?? (globalThis.__prismaStores = new Map());

export class UnknownStoreDbError extends Error {
  constructor(store: string) {
    super(`No database for store "${store}". Refusing to fall back to another brand's DB.`);
    this.name = "UnknownStoreDbError";
  }
}

// Zyvor's and Towish's business data (orders, shipments, costs, metrics, ...)
// each live in their own DB file for hard isolation — see
// prisma/split-zyvor-db.js and prisma/split-towish-db.js. Shukham stays in dev.db.
// Any other store must have its own provisioned file; an unknown id throws
// (it used to fall through to mainDb, i.e. Shukham's data).
export function getDb(brand: StoreId): PrismaClient {
  if (brand === "zyvor") return zyvorDb;
  if (brand === "towish") return towishDb;
  if (brand === "shukham") return mainDb;
  const cached = storeClients.get(brand);
  if (cached) return cached.proxy;
  if (!isProvisionedStoreDb(brand)) throw new UnknownStoreDbError(brand);
  const dbPath = brandDbPath(brand);
  const client = new ResilientClient(brand, () => createPrismaClient(dbPath));
  storeClients.set(brand, client);
  return client.proxy;
}

// Drops a signup store's cached client (signup rollback deletes its file).
export async function closeStoreDb(brand: StoreId): Promise<void> {
  const c = storeClients.get(brand);
  if (!c) return;
  storeClients.delete(brand);
  await c.close();
}

export { brandDbPath } from "./dbPaths";
