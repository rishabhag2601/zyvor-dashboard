-- Blueprint fix 4a (Zyvor, 2026-08-26): shared cross-process token bucket for
-- webparex.in + shipping-api.com v1, so the Next.js app and the standalone
-- cron scripts draw from ONE coordinated rate-limit budget per credential
-- instead of two independent per-process estimates.
CREATE TABLE IF NOT EXISTS "RateLimitBucket" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "tokens" REAL NOT NULL,
  "lastRefillEpoch" REAL NOT NULL,
  "cooldownUntilEpoch" REAL,
  "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
