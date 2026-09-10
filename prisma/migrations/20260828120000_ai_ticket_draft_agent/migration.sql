-- AI ticket-reply agent for Zyvor NDR support tickets (2026-08-28)
-- Draft-and-approve only, no auto-posting. See lib/aiTicketDraft.ts.

CREATE TABLE IF NOT EXISTS "AiTicketDraft" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "ticketId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "situationTag" TEXT NOT NULL,
    "lastCommentText" TEXT,
    "draftText" TEXT,
    "needsInput" BOOLEAN NOT NULL DEFAULT false,
    "needsInputNote" TEXT,
    "finalText" TEXT,
    "outcome" TEXT NOT NULL DEFAULT 'PENDING',
    "errorMessage" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" DATETIME
);
CREATE INDEX IF NOT EXISTS "AiTicketDraft_brand_ticketId_idx" ON "AiTicketDraft"("brand", "ticketId");
CREATE INDEX IF NOT EXISTS "AiTicketDraft_brand_createdAt_idx" ON "AiTicketDraft"("brand", "createdAt");

CREATE TABLE IF NOT EXISTS "AiApprovedExample" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "situationTag" TEXT NOT NULL,
    "commentText" TEXT NOT NULL,
    "replyText" TEXT NOT NULL,
    "wasEdited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "AiApprovedExample_brand_situationTag_createdAt_idx" ON "AiApprovedExample"("brand", "situationTag", "createdAt");

CREATE TABLE IF NOT EXISTS "AiTicketRule" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "AiTicketRule_brand_active_idx" ON "AiTicketRule"("brand", "active");
