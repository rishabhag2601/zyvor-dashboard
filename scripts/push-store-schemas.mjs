// Pushes prisma/schema.prisma to every signup store's DB (prisma/stores/*.db),
// the way `npm run db:push:all` does for zyvor.db, towish.db and dev.db.
// Part of db:push:all. Stops at the first failure and says which store.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const dir = process.env.STORES_DATABASE_DIR ?? path.join(process.cwd(), "prisma", "stores");
const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".db")) : [];
for (const f of files) {
  const dbPath = path.join(dir, f);
  console.log(`[push-store-schemas] ${f}`);
  execFileSync("npx", ["prisma", "db", "push"], { stdio: "inherit", env: { ...process.env, DATABASE_PATH: dbPath } });
}
console.log(`[push-store-schemas] ${files.length} store DB(s) up to date`);
