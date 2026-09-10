-- Pincode -> district/state reference table (Zyvor Shipments name-hover "place" line, 2026-08-28)
-- Universal geography reference, not brand-scoped. See lib/aiClient.ts-style
-- comment in schema.prisma for why district (not the raw post-office name)
-- is stored as the delivery place. Data loaded via scripts/import-pincodes.mjs.

CREATE TABLE IF NOT EXISTS "Pincode" (
    "pincode" TEXT NOT NULL PRIMARY KEY,
    "district" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
