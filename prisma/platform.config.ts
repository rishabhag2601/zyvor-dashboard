import path from "node:path";
import { defineConfig } from "prisma/config";

// Platform DB (store registry, POCs, onboarding). Used as
// `prisma db push --config prisma/platform.config.ts`; the brand DBs keep the
// root prisma.config.ts.
export default defineConfig({
  // Paths in a config file resolve from the config file's own folder (prisma/),
  // but the datasource url resolves from the working directory (repo root).
  schema: "platform.prisma",
  datasource: {
    url: `file:${process.env.PLATFORM_DATABASE_PATH ?? path.join("prisma", "platform.db")}`,
  },
});
