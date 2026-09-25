import path from "node:path";
import type { StoreId } from "./stores";

// File path of a brand's business DB, for code that opens it directly with
// @libsql/client (rate limiter, scripts). Mirrors getDb() in lib/db.ts:
// zyvor.db, towish.db (own files, 2026-09-25), dev.db for Shukham.
export function brandDbPath(brand: StoreId): string {
  if (brand === "zyvor") return process.env.ZYVOR_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "zyvor.db");
  if (brand === "towish") return process.env.TOWISH_DATABASE_PATH ?? path.join(process.cwd(), "prisma", "towish.db");
  return process.env.DATABASE_PATH ?? path.join(process.cwd(), "prisma", "dev.db");
}
