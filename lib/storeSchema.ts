// Creates a brand DB from prisma/store-schema.sql (the brand schema as SQL),
// without the Prisma CLI: it is too heavy to run inside the app on this box.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@libsql/client";

export function storeSchemaSql(): string {
  return fs.readFileSync(path.join(process.cwd(), "prisma", "store-schema.sql"), "utf8");
}

// Fails if the file already has tables: never re-applied to a live DB.
export async function applyStoreSchema(dbPath: string): Promise<void> {
  const client = createClient({ url: `file:${dbPath}` });
  try {
    const existing = await client.execute("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table'");
    if (Number(existing.rows[0].n) > 0) throw new Error(`${dbPath} already has tables`);
    await client.execute("PRAGMA journal_mode=WAL;");
    await client.executeMultiple(storeSchemaSql());
  } finally {
    client.close();
  }
}
