import { execSync } from "node:child_process";
import { storeSchemaSql } from "@/lib/storeSchema";

describe("prisma/store-schema.sql", () => {
  it("matches prisma/schema.prisma (else run npm run db:store-schema)", () => {
    const fresh = execSync("npx prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script", { stdio: ["ignore", "pipe", "ignore"] }).toString();
    expect(storeSchemaSql().split("\n").filter((l) => !l.startsWith("-- ") || l.startsWith("-- Create")).join("\n")).toBe(
      fresh.split("\n").filter((l) => !l.startsWith("-- ") || l.startsWith("-- Create")).join("\n"),
    );
  });
});
