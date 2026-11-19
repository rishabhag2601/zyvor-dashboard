// Creates a throwaway platform DB and points every DB path at a temp folder,
// so tests never open the real prisma/*.db files.
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export default function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "onboarding-tests-"));
  fs.mkdirSync(path.join(dir, "stores"));
  process.env.TEST_DB_DIR = dir;
  execSync("npx prisma db push --config prisma/platform.config.ts", {
    env: { ...process.env, PLATFORM_DATABASE_PATH: path.join(dir, "platform.db") },
    stdio: "ignore",
  });
  return () => fs.rmSync(dir, { recursive: true, force: true });
}
