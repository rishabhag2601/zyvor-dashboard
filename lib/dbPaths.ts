import fs from "node:fs";
import path from "node:path";
import type { StoreId } from "./stores";

// Store ids created by signup: lowercase slug, 2-40 chars. Checked before any
// id is turned into a file path.
export const STORE_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,38}[a-z0-9]$/;

// Folder for the business DBs of stores created by self-serve signup.
export function storesDbDir(): string {
  return process.env.STORES_DATABASE_DIR ?? path.join(process.cwd(), "prisma", "stores");
}

// File path of a brand's business DB, for code that opens it directly with
// @libsql/client (rate limiter, scripts). Mirrors getDb() in lib/db.ts:
// zyvor.db, towish.db (own files, 2026-09-25), dev.db for Shukham, and
// prisma/stores/<id>.db for any store created by signup.
export function brandDbPath(brand: StoreId): string {
  if (brand === "zyvor") return process.env.ZYVOR_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "zyvor.db");
  if (brand === "towish") return process.env.TOWISH_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "towish.db");
  if (brand === "shukham") return process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
  if (!STORE_SLUG_RE.test(brand)) throw new Error(`Invalid store id "${brand}"`);
  return path.join(storesDbDir(), `${brand}.db`);
}

// True when a signup store's DB file exists (provisioning creates it).
export function isProvisionedStoreDb(brand: string): boolean {
  return STORE_SLUG_RE.test(brand) && fs.existsSync(path.join(storesDbDir(), `${brand}.db`));
}
