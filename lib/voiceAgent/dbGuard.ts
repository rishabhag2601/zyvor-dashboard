import type { PrismaClient } from "@prisma/client";

// A call must never be dialled when its record cannot be saved. On
// 2026-09-26 zyvor.db was write-locked for ~46 min while NDR Call All kept
// dialling: 5 customers were called, the dial record (lastAttemptId) never
// landed, and every result was then rejected as "stale_attempt".

// Resolves to null when `table` can be written right now, else the error.
// An UPDATE matching no rows still needs SQLite's write lock, so this fails
// (after busy_timeout) exactly when the real write after the dial would.
export async function dbWriteBlocked(db: PrismaClient, table: string): Promise<string | null> {
  try {
    await db.$executeRawUnsafe(`UPDATE "${table}" SET "id" = "id" WHERE 0`);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message.split("\n").filter(Boolean).pop() ?? err.message : String(err);
  }
}

// For the record written after a successful dial: the call is already
// ringing, so try a few times before giving up.
export async function writeWithRetry<T>(write: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await write();
    } catch (err) {
      if (i >= tries) throw err;
      await new Promise((res) => setTimeout(res, 1000 * i));
    }
  }
}

export const DB_UNAVAILABLE_ERROR = "The database is busy or locked, so the call was not placed (it could not be recorded). Try again in a minute.";
