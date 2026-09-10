// Raw-SQL DailyMetric upserts, routed per-brand via getDb(brand).
// Prisma 7 + the libsql adapter generates invalid ON CONFLICT SQL for
// DailyMetric's composite PK (date, brand) via the typed .upsert() API, so
// this uses $executeRawUnsafe to bypass Prisma's query builder — but still
// goes through getDb(brand)'s connection (same PrismaLibSql adapter, so same
// WAL/busy_timeout/auto-reconnect as every other query), NOT a separate
// client. A prior version used its own standalone @libsql/client hardcoded to
// DATABASE_PATH (mainDb) regardless of the `brand` argument — every Zyvor
// sync (via /api/refresh's "Sync Live Data") silently wrote its DailyMetric
// row into mainDb (dev.db) instead of zyvor.db, violating Zyvor's DB
// isolation. Found + fixed 2026-09-02 — see project_zyvor_db_isolation_fix
// memory for the stray-row cleanup this required.
import { getDb } from "./db";
import type { StoreId } from "./stores";

const now = () => new Date().toISOString();

export async function upsertShopifyMetric(
  date: string, brand: string,
  shopifyOrders: number, shopifyRevenue: number, shopifyQuantity: number
): Promise<void> {
  await getDb(brand as StoreId).$executeRawUnsafe(
    `INSERT INTO DailyMetric
            (date, brand, metaSpend, impressions, clicks, ctr, purchases, roas,
             shopifyOrders, shopifyRevenue, shopifyQuantity, updatedAt)
          VALUES (?, ?, 0, 0, 0, 0, 0, 0, ?, ?, ?, ?)
          ON CONFLICT(date, brand) DO UPDATE SET
            shopifyOrders   = excluded.shopifyOrders,
            shopifyRevenue  = excluded.shopifyRevenue,
            shopifyQuantity = excluded.shopifyQuantity,
            updatedAt       = excluded.updatedAt`,
    date, brand, shopifyOrders, shopifyRevenue, shopifyQuantity, now(),
  );
}

export async function upsertMetaMetric(
  date: string, brand: string,
  metaSpend: number, impressions: number, clicks: number,
  ctr: number, purchases: number, roas: number, reach = 0
): Promise<void> {
  await getDb(brand as StoreId).$executeRawUnsafe(
    `INSERT INTO DailyMetric
            (date, brand, metaSpend, impressions, clicks, ctr, purchases, roas, reach,
             shopifyOrders, shopifyRevenue, shopifyQuantity, updatedAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)
          ON CONFLICT(date, brand) DO UPDATE SET
            metaSpend   = excluded.metaSpend,
            impressions = excluded.impressions,
            clicks      = excluded.clicks,
            ctr         = excluded.ctr,
            purchases   = excluded.purchases,
            roas        = excluded.roas,
            reach       = excluded.reach,
            updatedAt   = excluded.updatedAt`,
    date, brand, metaSpend, impressions, clicks, ctr, purchases, roas, reach, now(),
  );
}

export async function seedDailyMetric(
  date: string, brand: string,
  data: {
    metaSpend: number; impressions: number; clicks: number; ctr: number;
    purchases: number; roas: number; shopifyOrders: number; shopifyRevenue: number;
    shopifyQuantity?: number;
  }
): Promise<void> {
  await getDb(brand as StoreId).$executeRawUnsafe(
    `INSERT OR IGNORE INTO DailyMetric
            (date, brand, metaSpend, impressions, clicks, ctr, purchases, roas,
             shopifyOrders, shopifyRevenue, shopifyQuantity, updatedAt)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    date, brand,
    data.metaSpend, data.impressions, data.clicks, data.ctr,
    data.purchases, data.roas,
    data.shopifyOrders, data.shopifyRevenue, data.shopifyQuantity ?? 0,
    now(),
  );
}
