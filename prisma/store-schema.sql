-- Brand-DB schema as SQL, applied to a new store's prisma/stores/<id>.db at
-- signup (lib/provisioning.ts). Generated from prisma/schema.prisma, do not edit:
--   npm run db:store-schema
-- tests/storeSchema.test.ts fails when this file is out of date.
-- CreateTable
CREATE TABLE "Expense" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "date" DATETIME NOT NULL,
    "category" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "paymentMethod" TEXT NOT NULL DEFAULT 'upi',
    "notes" TEXT,
    "isRecurring" BOOLEAN NOT NULL DEFAULT false,
    "frequency" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Setting" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "value" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "WorkNote" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "date" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "author" TEXT,
    "done" BOOLEAN NOT NULL DEFAULT false,
    "doneAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ZyvorUser" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "passwordHash" TEXT,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "modules" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "lastLoginAt" DATETIME,
    "createdBy" INTEGER
);

-- CreateTable
CREATE TABLE "ZyvorOtp" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "userId" INTEGER NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" DATETIME NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "BankEntry" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "date" DATETIME NOT NULL,
    "balance" REAL NOT NULL,
    "notes" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Shipment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "provider" TEXT NOT NULL DEFAULT 'shipmozo',
    "shopifyOrderName" TEXT,
    "bigshipOrderId" TEXT,
    "orderId" TEXT,
    "referenceId" TEXT,
    "awbNumber" TEXT,
    "lrNumber" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "rtoDelivered" BOOLEAN NOT NULL DEFAULT false,
    "orderTags" TEXT,
    "shimozoInternalId" INTEGER,
    "courier" TEXT,
    "courierId" TEXT,
    "paymentType" TEXT,
    "codAmount" REAL,
    "shippingCost" REAL,
    "warehouseId" TEXT,
    "pickupScheduled" BOOLEAN NOT NULL DEFAULT false,
    "orderDate" DATETIME,
    "expectedDelivery" DATETIME,
    "statusUpdatedAt" DATETIME,
    "lastSynced" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "lastPolledAt" DATETIME,
    "lastStatusChangeAt" DATETIME,
    "nextPollDueAt" DATETIME,
    "pollNoChangeStreak" INTEGER NOT NULL DEFAULT 0,
    "trackingFailedCount" INTEGER NOT NULL DEFAULT 0,
    "trackingBroken" BOOLEAN NOT NULL DEFAULT false,
    "orderType" TEXT,
    "consigneeName" TEXT,
    "consigneePhone" TEXT,
    "consigneeAlternatePhone" TEXT,
    "consigneeEmail" TEXT,
    "consigneeAddressLine1" TEXT,
    "consigneeAddressLine2" TEXT,
    "consigneePinCode" TEXT,
    "consigneeCity" TEXT,
    "consigneeState" TEXT,
    "productDetail" TEXT,
    "weightGrams" REAL,
    "lengthCm" REAL,
    "widthCm" REAL,
    "heightCm" REAL,
    "gstEwaybillNumber" TEXT,
    "gstinNumber" TEXT,
    "returnReasonId" INTEGER,
    "customerRequest" TEXT,
    "reasonComment" TEXT,
    "courierService" TEXT,
    "labelGeneratedAt" DATETIME,
    "labelPrintedAt" DATETIME,
    "labelPrintedAwb" TEXT,
    "labelPrintBatch" TEXT
);

-- CreateTable
CREATE TABLE "ShipmentTrackingEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "awbNumber" TEXT,
    "eventTime" TEXT,
    "status" TEXT,
    "location" TEXT,
    "remark" TEXT,
    "raw" TEXT NOT NULL,
    "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "NdrAction" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "awb" TEXT,
    "action" TEXT NOT NULL,
    "addressNotes" TEXT,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "ticketId" TEXT,
    "responseNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "NdrCall" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "calledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "calledBy" TEXT
);

-- CreateTable
CREATE TABLE "NdrAiCall" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "awb" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastAttemptId" TEXT,
    "lastCalledAt" DATETIME,
    "status" TEXT NOT NULL,
    "outcome" TEXT,
    "summary" TEXT,
    "preferredDate" TEXT,
    "preferredTime" TEXT,
    "addressNote" TEXT,
    "alternatePhone" TEXT,
    "deliveryAddress" TEXT,
    "addressStatus" TEXT,
    "correctedAddress" TEXT,
    "ticketAction" TEXT,
    "autoCalls" INTEGER NOT NULL DEFAULT 0,
    "firstAutoCallAt" DATETIME,
    "lastAutoSlot" TEXT,
    "autoStoppedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "NdrReplyRule" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "replyText" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "NdrAutoReplyLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "awb" TEXT,
    "ticketId" TEXT NOT NULL,
    "reasonText" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "replyText" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "NdrReasonClassification" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "reasonKey" TEXT NOT NULL,
    "reasonText" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "NdrAutoReplySettings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "autoReplyEnabled" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ShipmentCancelLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "shipmentId" INTEGER NOT NULL,
    "orderName" TEXT,
    "shimozoId" TEXT,
    "status" TEXT NOT NULL,
    "responseNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT
);

-- CreateTable
CREATE TABLE "VoiceAgentLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "orderId" TEXT,
    "phone" TEXT,
    "outcome" TEXT,
    "callNumber" INTEGER,
    "summary" TEXT,
    "transcript" TEXT,
    "interactionId" TEXT,
    "requestJson" TEXT NOT NULL,
    "responseJson" TEXT,
    "resultOk" BOOLEAN NOT NULL,
    "errorNote" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "VoiceAgentPendingShare" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "productUrl" TEXT NOT NULL,
    "productName" TEXT,
    "orderId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" DATETIME,
    "doneBy" TEXT
);

-- CreateTable
CREATE TABLE "ShipmozoRateQuote" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderId" TEXT,
    "pickupPincode" TEXT NOT NULL,
    "deliveryPincode" TEXT NOT NULL,
    "paymentType" TEXT NOT NULL,
    "shipmentType" TEXT NOT NULL,
    "orderAmount" REAL,
    "weightGrams" REAL,
    "dimensions" TEXT NOT NULL,
    "response" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ShipmozoPincodeCheck" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "pickupPincode" TEXT NOT NULL,
    "deliveryPincode" TEXT NOT NULL,
    "serviceable" BOOLEAN NOT NULL,
    "checkedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ShipmozoReturnReason" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "shipmozoId" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "syncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Warehouse" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "shipmozoId" TEXT NOT NULL,
    "addressTitle" TEXT NOT NULL,
    "name" TEXT,
    "phone" TEXT,
    "altPhone" TEXT,
    "email" TEXT,
    "addressLineOne" TEXT NOT NULL DEFAULT '',
    "addressLineTwo" TEXT,
    "pincode" TEXT NOT NULL DEFAULT '',
    "city" TEXT,
    "state" TEXT,
    "country" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WalletTransaction" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "passbookId" INTEGER NOT NULL,
    "txnDate" DATETIME NOT NULL,
    "orderId" TEXT,
    "awb" TEXT,
    "narration" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "balance" REAL,
    "raw" TEXT NOT NULL,
    "syncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "name" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL,
    "customerName" TEXT NOT NULL,
    "totalPrice" REAL NOT NULL,
    "financialStatus" TEXT NOT NULL,
    "fulfillmentStatus" TEXT NOT NULL,
    "lineItemCount" INTEGER NOT NULL,
    "lineItems" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "checkoutId" TEXT,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "cancelledAt" DATETIME,
    "syncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "RefundLineItem" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "refundId" TEXT NOT NULL,
    "refundDate" DATETIME NOT NULL,
    "productTitle" TEXT NOT NULL,
    "variantId" TEXT NOT NULL DEFAULT '',
    "variantTitle" TEXT,
    "quantity" INTEGER NOT NULL
);

-- CreateTable
CREATE TABLE "OrderCall" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "callNumber" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "calledAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "calledBy" TEXT
);

-- CreateTable
CREATE TABLE "OrderComment" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "comment" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedBy" TEXT
);

-- CreateTable
CREATE TABLE "ProductCost" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "product" REAL NOT NULL DEFAULT 0,
    "transport" REAL NOT NULL DEFAULT 0,
    "packaging" REAL NOT NULL DEFAULT 0,
    "shipping" REAL NOT NULL DEFAULT 0,
    "transactionFee" REAL NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "ProductPriceHistory" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "productType" TEXT NOT NULL,
    "variant" TEXT NOT NULL DEFAULT 'single',
    "prepaid" REAL NOT NULL,
    "cod" REAL NOT NULL,
    "effectiveFrom" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ChatMessage" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "MetaAdHealth" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "date" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityType" TEXT NOT NULL DEFAULT 'ad',
    "entityName" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "campaignId" TEXT NOT NULL DEFAULT '',
    "campaignName" TEXT NOT NULL DEFAULT '',
    "adSetId" TEXT NOT NULL DEFAULT '',
    "adSetName" TEXT NOT NULL DEFAULT '',
    "spend" REAL NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "ctr" REAL NOT NULL DEFAULT 0,
    "cpm" REAL NOT NULL DEFAULT 0,
    "cpc" REAL NOT NULL DEFAULT 0,
    "purchases" INTEGER NOT NULL DEFAULT 0,
    "reach" INTEGER NOT NULL DEFAULT 0,
    "dailyBudget" REAL NOT NULL DEFAULT 0,
    "updatedAt" TEXT NOT NULL DEFAULT ''
);

-- CreateTable
CREATE TABLE "MetaAdvisorMessage" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL DEFAULT ''
);

-- CreateTable
CREATE TABLE "MetaPlatformInsight" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "date" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "spend" REAL NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "purchases" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TEXT NOT NULL DEFAULT ''
);

-- CreateTable
CREATE TABLE "MetaCreative" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "adId" TEXT NOT NULL,
    "creativeId" TEXT NOT NULL DEFAULT '',
    "objectType" TEXT NOT NULL DEFAULT '',
    "thumbnailUrl" TEXT NOT NULL DEFAULT '',
    "videoId" TEXT NOT NULL DEFAULT '',
    "imageUrl" TEXT NOT NULL DEFAULT '',
    "title" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "updatedAt" TEXT NOT NULL DEFAULT ''
);

-- CreateTable
CREATE TABLE "DailyMetric" (
    "date" TEXT NOT NULL,
    "brand" TEXT NOT NULL DEFAULT 'towish',
    "metaSpend" REAL NOT NULL DEFAULT 0,
    "impressions" INTEGER NOT NULL DEFAULT 0,
    "clicks" INTEGER NOT NULL DEFAULT 0,
    "ctr" REAL NOT NULL DEFAULT 0,
    "purchases" INTEGER NOT NULL DEFAULT 0,
    "roas" REAL NOT NULL DEFAULT 0,
    "reach" INTEGER NOT NULL DEFAULT 0,
    "shopifyOrders" INTEGER NOT NULL DEFAULT 0,
    "shopifyRevenue" REAL NOT NULL DEFAULT 0,
    "shopifyQuantity" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" DATETIME NOT NULL,

    PRIMARY KEY ("date", "brand")
);

-- CreateTable
CREATE TABLE "RateLimitBucket" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "tokens" REAL NOT NULL,
    "lastRefillEpoch" REAL NOT NULL,
    "cooldownUntilEpoch" REAL,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "AiTicketDraft" (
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

-- CreateTable
CREATE TABLE "AiApprovedExample" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "situationTag" TEXT NOT NULL,
    "commentText" TEXT NOT NULL,
    "replyText" TEXT NOT NULL,
    "wasEdited" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AiTicketRule" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaContact" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "optedIn" BOOLEAN NOT NULL DEFAULT true,
    "optOutAt" DATETIME,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "lastOrderAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaTemplate" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "metaName" TEXT NOT NULL DEFAULT '',
    "category" TEXT NOT NULL DEFAULT 'UTILITY',
    "language" TEXT NOT NULL DEFAULT 'en',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "headerType" TEXT NOT NULL DEFAULT 'NONE',
    "headerText" TEXT NOT NULL DEFAULT '',
    "bodyText" TEXT NOT NULL,
    "footerText" TEXT NOT NULL DEFAULT '',
    "buttons" TEXT NOT NULL DEFAULT '[]',
    "variables" TEXT NOT NULL DEFAULT '[]',
    "metaTemplateId" TEXT NOT NULL DEFAULT '',
    "rejectedReason" TEXT NOT NULL DEFAULT '',
    "authConfig" TEXT NOT NULL DEFAULT '{}',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaAutomation" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "delayMinutes" INTEGER NOT NULL DEFAULT 0,
    "config" TEXT NOT NULL DEFAULT '{}',
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaMessage" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "direction" TEXT NOT NULL DEFAULT 'out',
    "templateKey" TEXT NOT NULL DEFAULT '',
    "trigger" TEXT NOT NULL DEFAULT '',
    "campaignId" INTEGER,
    "orderName" TEXT NOT NULL DEFAULT '',
    "waMessageId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'queued',
    "error" TEXT NOT NULL DEFAULT '',
    "body" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaCampaign" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "segment" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "scheduledAt" DATETIME,
    "totalCount" INTEGER NOT NULL DEFAULT 0,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "runAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaWebhookLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "payload" TEXT NOT NULL,
    "result" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "XConversion" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "value" REAL NOT NULL,
    "numberItems" INTEGER NOT NULL,
    "identifiers" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL,
    "isCod" BOOLEAN NOT NULL DEFAULT false,
    "payload" TEXT NOT NULL DEFAULT '{}',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "httpStatus" INTEGER,
    "response" TEXT NOT NULL DEFAULT '',
    "sentAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Pincode" (
    "pincode" TEXT NOT NULL PRIMARY KEY,
    "district" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "InventoryAlertVariant" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "variantId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "inventoryItemId" TEXT NOT NULL,
    "productTitle" TEXT NOT NULL,
    "variantTitle" TEXT NOT NULL,
    "sku" TEXT NOT NULL DEFAULT '',
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "alerted" BOOLEAN NOT NULL DEFAULT false,
    "lastQty" INTEGER,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "WaAlertRecipient" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "label" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AdComment" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "brand" TEXT NOT NULL,
    "postId" TEXT NOT NULL,
    "platform" TEXT NOT NULL DEFAULT 'facebook',
    "source" TEXT NOT NULL DEFAULT 'ad',
    "postTitle" TEXT NOT NULL DEFAULT '',
    "permalink" TEXT NOT NULL DEFAULT '',
    "adId" TEXT NOT NULL DEFAULT '',
    "adName" TEXT NOT NULL DEFAULT '',
    "parentId" TEXT NOT NULL DEFAULT '',
    "fromId" TEXT NOT NULL DEFAULT '',
    "fromName" TEXT NOT NULL DEFAULT '',
    "message" TEXT NOT NULL DEFAULT '',
    "createdTime" DATETIME NOT NULL,
    "likeCount" INTEGER NOT NULL DEFAULT 0,
    "commentCount" INTEGER NOT NULL DEFAULT 0,
    "isHidden" BOOLEAN NOT NULL DEFAULT false,
    "classification" TEXT NOT NULL DEFAULT '',
    "classifiedReason" TEXT NOT NULL DEFAULT '',
    "suggestedReply" TEXT NOT NULL DEFAULT '',
    "intent" TEXT NOT NULL DEFAULT '',
    "answerable" BOOLEAN NOT NULL DEFAULT false,
    "language" TEXT NOT NULL DEFAULT '',
    "messageEn" TEXT NOT NULL DEFAULT '',
    "suggestedReplyEn" TEXT NOT NULL DEFAULT '',
    "attackType" TEXT NOT NULL DEFAULT '',
    "productId" TEXT NOT NULL DEFAULT '',
    "dmText" TEXT NOT NULL DEFAULT '',
    "dmTextEn" TEXT NOT NULL DEFAULT '',
    "dmSentAt" DATETIME,
    "replyText" TEXT NOT NULL DEFAULT '',
    "repliedBy" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'new',
    "moderatedAt" DATETIME,
    "syncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AdCommentLog" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "commentId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "before" TEXT NOT NULL DEFAULT '{}',
    "after" TEXT NOT NULL DEFAULT '{}',
    "ok" BOOLEAN NOT NULL DEFAULT true,
    "error" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AdCommentSettings" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "autoReplyGood" BOOLEAN NOT NULL DEFAULT false,
    "autoHideSpam" BOOLEAN NOT NULL DEFAULT false,
    "autoDeleteAttacks" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "AiCallOrder" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "orderName" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "callsToday" INTEGER NOT NULL DEFAULT 0,
    "dateBucket" TEXT,
    "lastCalledAt" DATETIME,
    "lastAttemptId" TEXT,
    "outcome" TEXT,
    "outcomeAttempt" INTEGER,
    "dailyCapOverride" INTEGER,
    "autoCalls" INTEGER NOT NULL DEFAULT 0,
    "firstAutoCallAt" DATETIME,
    "lastAutoSlot" TEXT,
    "autoStoppedAt" DATETIME,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SupportEmail" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "mailbox" TEXT NOT NULL,
    "uidValidity" TEXT NOT NULL,
    "uid" INTEGER NOT NULL,
    "direction" TEXT NOT NULL,
    "messageId" TEXT NOT NULL DEFAULT '',
    "inReplyTo" TEXT NOT NULL DEFAULT '',
    "referencesJson" TEXT NOT NULL DEFAULT '[]',
    "threadId" TEXT NOT NULL DEFAULT '',
    "fromAddress" TEXT NOT NULL DEFAULT '',
    "fromName" TEXT NOT NULL DEFAULT '',
    "toJson" TEXT NOT NULL DEFAULT '[]',
    "ccJson" TEXT NOT NULL DEFAULT '[]',
    "bccJson" TEXT NOT NULL DEFAULT '[]',
    "replyToJson" TEXT NOT NULL DEFAULT '[]',
    "deliveredTo" TEXT NOT NULL DEFAULT '',
    "subject" TEXT NOT NULL DEFAULT '',
    "date" DATETIME NOT NULL,
    "textBody" TEXT NOT NULL DEFAULT '',
    "htmlBody" TEXT NOT NULL DEFAULT '',
    "headersJson" TEXT NOT NULL DEFAULT '[]',
    "attachmentsJson" TEXT NOT NULL DEFAULT '[]',
    "size" INTEGER NOT NULL DEFAULT 0,
    "category" TEXT NOT NULL DEFAULT '',
    "categoryReason" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'new',
    "repliedAt" DATETIME,
    "matchedOrdersJson" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "SupportEmailRaw" (
    "emailId" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "raw" BLOB NOT NULL
);

-- CreateTable
CREATE TABLE "SupportCase" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "emailId" INTEGER NOT NULL,
    "draftId" INTEGER,
    "customerEmail" TEXT NOT NULL DEFAULT '',
    "orderName" TEXT NOT NULL DEFAULT '',
    "intent" TEXT NOT NULL DEFAULT '',
    "decision" TEXT NOT NULL DEFAULT '',
    "actionType" TEXT NOT NULL DEFAULT '',
    "fee" INTEGER,
    "policyClause" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "confidence" REAL NOT NULL DEFAULT 0,
    "lookupJson" TEXT NOT NULL DEFAULT '{}',
    "visionJson" TEXT NOT NULL DEFAULT '{}',
    "verifyJson" TEXT NOT NULL DEFAULT '{}',
    "held" BOOLEAN NOT NULL DEFAULT false,
    "sentAuto" BOOLEAN NOT NULL DEFAULT false,
    "actionStatus" TEXT NOT NULL DEFAULT '',
    "actionNote" TEXT NOT NULL DEFAULT '',
    "resolvedBy" TEXT NOT NULL DEFAULT '',
    "resolvedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SupportLesson" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "draftId" INTEGER NOT NULL,
    "emailId" INTEGER NOT NULL,
    "intent" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "customerText" TEXT NOT NULL DEFAULT '',
    "aiDraft" TEXT NOT NULL DEFAULT '',
    "finalReply" TEXT NOT NULL,
    "similarity" REAL NOT NULL DEFAULT 0,
    "changeLevel" TEXT NOT NULL DEFAULT '',
    "lessonsJson" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT NOT NULL DEFAULT '',
    "sentBy" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "IgConversation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "brand" TEXT NOT NULL,
    "igsid" TEXT NOT NULL,
    "username" TEXT NOT NULL DEFAULT '',
    "lastMessageAt" DATETIME NOT NULL,
    "lastInboundAt" DATETIME,
    "lastInboundId" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'new',
    "draftForId" TEXT NOT NULL DEFAULT '',
    "draft" TEXT NOT NULL DEFAULT '',
    "draftEn" TEXT NOT NULL DEFAULT '',
    "intent" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT '',
    "answerable" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL DEFAULT '',
    "abusive" BOOLEAN NOT NULL DEFAULT false,
    "ordersJson" TEXT NOT NULL DEFAULT '[]',
    "repliedBy" TEXT NOT NULL DEFAULT '',
    "syncedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "IgMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "brand" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "fromMe" BOOLEAN NOT NULL,
    "text" TEXT NOT NULL DEFAULT '',
    "attachments" TEXT NOT NULL DEFAULT '',
    "createdTime" DATETIME NOT NULL,
    "textEn" TEXT NOT NULL DEFAULT ''
);

-- CreateTable
CREATE TABLE "SocialLesson" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'comment',
    "refId" TEXT NOT NULL,
    "intent" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT '',
    "kind" TEXT NOT NULL,
    "customerText" TEXT NOT NULL DEFAULT '',
    "aiDraft" TEXT NOT NULL DEFAULT '',
    "finalReply" TEXT NOT NULL,
    "similarity" REAL NOT NULL DEFAULT 0,
    "changeLevel" TEXT NOT NULL DEFAULT '',
    "lessonsJson" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "error" TEXT NOT NULL DEFAULT '',
    "sentBy" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "SupportEmailDraft" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brand" TEXT NOT NULL,
    "emailId" INTEGER NOT NULL,
    "toAddress" TEXT NOT NULL,
    "ccJson" TEXT NOT NULL DEFAULT '[]',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "originalBody" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "model" TEXT NOT NULL DEFAULT '',
    "contextJson" TEXT NOT NULL DEFAULT '{}',
    "error" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL DEFAULT 'ai',
    "approvedBy" TEXT NOT NULL DEFAULT '',
    "sentAt" DATETIME,
    "sentMessageId" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "VideoJob" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "productTitle" TEXT NOT NULL DEFAULT '',
    "sourceImagePath" TEXT NOT NULL DEFAULT '',
    "prompt" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "aspectRatio" TEXT NOT NULL,
    "durationSec" INTEGER NOT NULL,
    "audio" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "operationName" TEXT NOT NULL DEFAULT '',
    "outputPath" TEXT NOT NULL DEFAULT '',
    "estCostInr" REAL NOT NULL DEFAULT 0,
    "error" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);

-- CreateTable
CREATE TABLE "VideoReel" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "brief" TEXT NOT NULL,
    "aspectRatio" TEXT NOT NULL DEFAULT '9:16',
    "model" TEXT NOT NULL,
    "clipAudio" BOOLEAN NOT NULL DEFAULT false,
    "photoPathsJson" TEXT NOT NULL DEFAULT '[]',
    "musicPath" TEXT NOT NULL DEFAULT '',
    "storyboardJson" TEXT NOT NULL DEFAULT '',
    "sceneJobIdsJson" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'planning',
    "renderProgress" REAL NOT NULL DEFAULT 0,
    "outputPath" TEXT NOT NULL DEFAULT '',
    "planCostInr" REAL NOT NULL DEFAULT 0,
    "error" TEXT NOT NULL DEFAULT '',
    "createdBy" TEXT NOT NULL DEFAULT '',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);

-- CreateIndex
CREATE INDEX "WorkNote_date_idx" ON "WorkNote"("date");

-- CreateIndex
CREATE UNIQUE INDEX "ZyvorUser_email_key" ON "ZyvorUser"("email");

-- CreateIndex
CREATE INDEX "ZyvorOtp_userId_idx" ON "ZyvorOtp"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_bigshipOrderId_key" ON "Shipment"("bigshipOrderId");

-- CreateIndex
CREATE UNIQUE INDEX "Shipment_orderId_key" ON "Shipment"("orderId");

-- CreateIndex
CREATE INDEX "Shipment_shopifyOrderName_idx" ON "Shipment"("shopifyOrderName");

-- CreateIndex
CREATE INDEX "Shipment_brand_provider_orderDate_idx" ON "Shipment"("brand", "provider", "orderDate");

-- CreateIndex
CREATE INDEX "Shipment_brand_provider_status_idx" ON "Shipment"("brand", "provider", "status");

-- CreateIndex
CREATE INDEX "Shipment_brand_provider_consigneePinCode_idx" ON "Shipment"("brand", "provider", "consigneePinCode");

-- CreateIndex
CREATE INDEX "Shipment_brand_provider_consigneeCity_idx" ON "Shipment"("brand", "provider", "consigneeCity");

-- CreateIndex
CREATE INDEX "Shipment_brand_provider_status_nextPollDueAt_idx" ON "Shipment"("brand", "provider", "status", "nextPollDueAt");

-- CreateIndex
CREATE INDEX "Shipment_brand_provider_courier_idx" ON "Shipment"("brand", "provider", "courier");

-- CreateIndex
CREATE INDEX "ShipmentTrackingEvent_brand_orderId_idx" ON "ShipmentTrackingEvent"("brand", "orderId");

-- CreateIndex
CREATE INDEX "ShipmentTrackingEvent_brand_awbNumber_idx" ON "ShipmentTrackingEvent"("brand", "awbNumber");

-- CreateIndex
CREATE INDEX "NdrAction_brand_orderId_idx" ON "NdrAction"("brand", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "NdrCall_brand_orderName_key" ON "NdrCall"("brand", "orderName");

-- CreateIndex
CREATE UNIQUE INDEX "NdrAiCall_brand_orderName_key" ON "NdrAiCall"("brand", "orderName");

-- CreateIndex
CREATE UNIQUE INDEX "NdrReplyRule_brand_category_key" ON "NdrReplyRule"("brand", "category");

-- CreateIndex
CREATE INDEX "NdrAutoReplyLog_brand_ticketId_createdAt_idx" ON "NdrAutoReplyLog"("brand", "ticketId", "createdAt");

-- CreateIndex
CREATE INDEX "NdrAutoReplyLog_brand_action_createdAt_idx" ON "NdrAutoReplyLog"("brand", "action", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "NdrReasonClassification_reasonKey_key" ON "NdrReasonClassification"("reasonKey");

-- CreateIndex
CREATE UNIQUE INDEX "NdrAutoReplySettings_brand_key" ON "NdrAutoReplySettings"("brand");

-- CreateIndex
CREATE INDEX "ShipmentCancelLog_brand_shipmentId_idx" ON "ShipmentCancelLog"("brand", "shipmentId");

-- CreateIndex
CREATE INDEX "VoiceAgentLog_brand_endpoint_createdAt_idx" ON "VoiceAgentLog"("brand", "endpoint", "createdAt");

-- CreateIndex
CREATE INDEX "VoiceAgentLog_brand_orderId_idx" ON "VoiceAgentLog"("brand", "orderId");

-- CreateIndex
CREATE INDEX "VoiceAgentPendingShare_brand_status_createdAt_idx" ON "VoiceAgentPendingShare"("brand", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ShipmozoReturnReason_brand_shipmozoId_key" ON "ShipmozoReturnReason"("brand", "shipmozoId");

-- CreateIndex
CREATE UNIQUE INDEX "Warehouse_brand_shipmozoId_key" ON "Warehouse"("brand", "shipmozoId");

-- CreateIndex
CREATE INDEX "WalletTransaction_brand_txnDate_idx" ON "WalletTransaction"("brand", "txnDate");

-- CreateIndex
CREATE INDEX "WalletTransaction_brand_orderId_idx" ON "WalletTransaction"("brand", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "WalletTransaction_brand_passbookId_key" ON "WalletTransaction"("brand", "passbookId");

-- CreateIndex
CREATE INDEX "Order_brand_createdAt_idx" ON "Order"("brand", "createdAt");

-- CreateIndex
CREATE INDEX "Order_brand_name_idx" ON "Order"("brand", "name");

-- CreateIndex
CREATE INDEX "RefundLineItem_brand_refundDate_idx" ON "RefundLineItem"("brand", "refundDate");

-- CreateIndex
CREATE UNIQUE INDEX "RefundLineItem_brand_refundId_orderId_variantId_productTitle_key" ON "RefundLineItem"("brand", "refundId", "orderId", "variantId", "productTitle");

-- CreateIndex
CREATE UNIQUE INDEX "OrderCall_brand_orderName_callNumber_key" ON "OrderCall"("brand", "orderName", "callNumber");

-- CreateIndex
CREATE UNIQUE INDEX "OrderComment_brand_orderName_key" ON "OrderComment"("brand", "orderName");

-- CreateIndex
CREATE UNIQUE INDEX "ProductCost_brand_productId_key" ON "ProductCost"("brand", "productId");

-- CreateIndex
CREATE UNIQUE INDEX "ProductPriceHistory_brand_productType_variant_effectiveFrom_key" ON "ProductPriceHistory"("brand", "productType", "variant", "effectiveFrom");

-- CreateIndex
CREATE UNIQUE INDEX "MetaAdHealth_date_brand_entityId_key" ON "MetaAdHealth"("date", "brand", "entityId");

-- CreateIndex
CREATE UNIQUE INDEX "MetaPlatformInsight_date_brand_platform_key" ON "MetaPlatformInsight"("date", "brand", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "MetaCreative_brand_adId_key" ON "MetaCreative"("brand", "adId");

-- CreateIndex
CREATE INDEX "AiTicketDraft_brand_ticketId_idx" ON "AiTicketDraft"("brand", "ticketId");

-- CreateIndex
CREATE INDEX "AiTicketDraft_brand_createdAt_idx" ON "AiTicketDraft"("brand", "createdAt");

-- CreateIndex
CREATE INDEX "AiApprovedExample_brand_situationTag_createdAt_idx" ON "AiApprovedExample"("brand", "situationTag", "createdAt");

-- CreateIndex
CREATE INDEX "AiTicketRule_brand_active_idx" ON "AiTicketRule"("brand", "active");

-- CreateIndex
CREATE UNIQUE INDEX "WaContact_brand_phone_key" ON "WaContact"("brand", "phone");

-- CreateIndex
CREATE UNIQUE INDEX "WaTemplate_brand_key_key" ON "WaTemplate"("brand", "key");

-- CreateIndex
CREATE UNIQUE INDEX "WaAutomation_brand_trigger_key" ON "WaAutomation"("brand", "trigger");

-- CreateIndex
CREATE UNIQUE INDEX "WaEvent_brand_dedupeKey_key" ON "WaEvent"("brand", "dedupeKey");

-- CreateIndex
CREATE INDEX "WaWebhookLog_brand_source_createdAt_idx" ON "WaWebhookLog"("brand", "source", "createdAt");

-- CreateIndex
CREATE INDEX "XConversion_brand_status_idx" ON "XConversion"("brand", "status");

-- CreateIndex
CREATE INDEX "XConversion_brand_createdAt_idx" ON "XConversion"("brand", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "XConversion_brand_orderId_key" ON "XConversion"("brand", "orderId");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryAlertVariant_brand_variantId_key" ON "InventoryAlertVariant"("brand", "variantId");

-- CreateIndex
CREATE UNIQUE INDEX "WaAlertRecipient_brand_phone_key" ON "WaAlertRecipient"("brand", "phone");

-- CreateIndex
CREATE INDEX "AdComment_brand_postId_idx" ON "AdComment"("brand", "postId");

-- CreateIndex
CREATE INDEX "AdComment_brand_classification_status_idx" ON "AdComment"("brand", "classification", "status");

-- CreateIndex
CREATE INDEX "AdComment_brand_isHidden_idx" ON "AdComment"("brand", "isHidden");

-- CreateIndex
CREATE INDEX "AdComment_brand_platform_source_idx" ON "AdComment"("brand", "platform", "source");

-- CreateIndex
CREATE INDEX "AdCommentLog_brand_commentId_idx" ON "AdCommentLog"("brand", "commentId");

-- CreateIndex
CREATE UNIQUE INDEX "AdCommentSettings_brand_key" ON "AdCommentSettings"("brand");

-- CreateIndex
CREATE INDEX "AiCallOrder_brand_outcome_idx" ON "AiCallOrder"("brand", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "AiCallOrder_brand_orderName_key" ON "AiCallOrder"("brand", "orderName");

-- CreateIndex
CREATE INDEX "SupportEmail_brand_direction_date_idx" ON "SupportEmail"("brand", "direction", "date");

-- CreateIndex
CREATE INDEX "SupportEmail_brand_messageId_idx" ON "SupportEmail"("brand", "messageId");

-- CreateIndex
CREATE INDEX "SupportEmail_brand_threadId_idx" ON "SupportEmail"("brand", "threadId");

-- CreateIndex
CREATE INDEX "SupportEmail_brand_inReplyTo_idx" ON "SupportEmail"("brand", "inReplyTo");

-- CreateIndex
CREATE UNIQUE INDEX "SupportEmail_brand_mailbox_uidValidity_uid_key" ON "SupportEmail"("brand", "mailbox", "uidValidity", "uid");

-- CreateIndex
CREATE INDEX "SupportCase_brand_actionStatus_createdAt_idx" ON "SupportCase"("brand", "actionStatus", "createdAt");

-- CreateIndex
CREATE INDEX "SupportCase_brand_emailId_idx" ON "SupportCase"("brand", "emailId");

-- CreateIndex
CREATE INDEX "SupportCase_brand_customerEmail_idx" ON "SupportCase"("brand", "customerEmail");

-- CreateIndex
CREATE INDEX "SupportCase_brand_createdAt_idx" ON "SupportCase"("brand", "createdAt");

-- CreateIndex
CREATE INDEX "SupportLesson_brand_intent_createdAt_idx" ON "SupportLesson"("brand", "intent", "createdAt");

-- CreateIndex
CREATE INDEX "SupportLesson_brand_status_idx" ON "SupportLesson"("brand", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SupportLesson_brand_draftId_key" ON "SupportLesson"("brand", "draftId");

-- CreateIndex
CREATE INDEX "IgConversation_brand_status_lastMessageAt_idx" ON "IgConversation"("brand", "status", "lastMessageAt");

-- CreateIndex
CREATE INDEX "IgMessage_brand_conversationId_createdTime_idx" ON "IgMessage"("brand", "conversationId", "createdTime");

-- CreateIndex
CREATE INDEX "SocialLesson_brand_channel_intent_createdAt_idx" ON "SocialLesson"("brand", "channel", "intent", "createdAt");

-- CreateIndex
CREATE INDEX "SocialLesson_brand_status_idx" ON "SocialLesson"("brand", "status");

-- CreateIndex
CREATE UNIQUE INDEX "SocialLesson_brand_channel_refId_key" ON "SocialLesson"("brand", "channel", "refId");

-- CreateIndex
CREATE INDEX "SupportEmailDraft_brand_emailId_idx" ON "SupportEmailDraft"("brand", "emailId");

-- CreateIndex
CREATE INDEX "VideoJob_status_idx" ON "VideoJob"("status");

-- CreateIndex
CREATE INDEX "VideoJob_createdAt_idx" ON "VideoJob"("createdAt");

-- CreateIndex
CREATE INDEX "VideoReel_status_idx" ON "VideoReel"("status");

