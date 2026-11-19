// Creates throwaway DBs in a temp folder (platform DB via prisma db push,
// brand DBs from prisma/store-schema.sql) and points every DB path there,
// so tests never open the real prisma/*.db files.
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient } from "@libsql/client";

export default async function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "onboarding-tests-"));
  fs.mkdirSync(path.join(dir, "stores"));
  fs.mkdirSync(path.join(dir, "outbox"));
  process.env.TEST_DB_DIR = dir;
  execSync("npx prisma db push --config prisma/platform.config.ts", {
    env: { ...process.env, PLATFORM_DATABASE_PATH: path.join(dir, "platform.db") },
    stdio: "ignore",
  });
  const sql = fs.readFileSync(path.join("prisma", "store-schema.sql"), "utf8");
  for (const f of ["dev.db", "zyvor.db", "towish.db"]) {
    const c = createClient({ url: `file:${path.join(dir, f)}` });
    await c.executeMultiple(sql);
    c.close();
  }
  return () => fs.rmSync(dir, { recursive: true, force: true });
}
