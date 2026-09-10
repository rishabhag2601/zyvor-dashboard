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
  public readonly proxy: PrismaClient;

  constructor(label: string, factory: () => PrismaClient) {
    this.label = label;
    this.factory = factory;
    this.client = factory();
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
    try {
      return await this.invoke(this.client, callPath, args);
    } catch (err) {
      if (!isConnectionError(err)) throw err;
      const pathStr = callPath.join(".");
      console.error(`[db:${this.label}] connection error on ${pathStr}, recycling: ${(err as Error).message}`);
      this.recycle(`query-error:${pathStr}`);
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
    this.client = this.factory();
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

async function applyPragmas(client: PrismaClient, label: string): Promise<void> {
  try {
    await client.$executeRawUnsafe("PRAGMA journal_mode=WAL;");
    await client.$executeRawUnsafe(`PRAGMA busy_timeout=${SQLITE_BUSY_TIMEOUT_MS};`);
  } catch (err) {
    console.error(`[db:${label}] failed to apply PRAGMAs (journal_mode/busy_timeout):`, err instanceof Error ? err.message : err);
  }
}

function createPrismaClient(dbPath: string, label: string): PrismaClient {
  const adapter = new PrismaLibSql({ url: `file:${dbPath}` });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client = new PrismaClient({ adapter } as any);
  void applyPragmas(client, label);
  return client;
}

function createMainResilientClient(): ResilientClient {
  const dbPath = process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
  return new ResilientClient("main", () => createPrismaClient(dbPath, "main"));
}

function createZyvorResilientClient(): ResilientClient {
  const dbPath = process.env.ZYVOR_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "zyvor.db");
  return new ResilientClient("zyvor", () => createPrismaClient(dbPath, "zyvor"));
}

const mainResilient: ResilientClient =
  globalThis.__prismaMain ?? (globalThis.__prismaMain = createMainResilientClient());

const zyvorResilient: ResilientClient =
  globalThis.__prismaZyvor ?? (globalThis.__prismaZyvor = createZyvorResilientClient());

// Shared DB — towish, shukham, and brand-agnostic tables (Setting, MetaAdvisorMessage)
// live here regardless of active brand. See lib/settingsServer.ts for why Setting
// can't be brand-routed: it mixes global keys with "<brand>:key" prefixed rows.
export const mainDb: PrismaClient = mainResilient.proxy;

const zyvorDb: PrismaClient = zyvorResilient.proxy;

// Zyvor's business data (orders, shipments, costs, metrics, ...) lives in its own
// DB file for hard isolation from towish/shukham — see prisma/split-zyvor-db.js.
export function getDb(brand: StoreId): PrismaClient {
  return brand === "zyvor" ? zyvorDb : mainDb;
}
