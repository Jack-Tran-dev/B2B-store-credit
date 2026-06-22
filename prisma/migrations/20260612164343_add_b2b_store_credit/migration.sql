-- CreateTable
CREATE TABLE "CreditProgramConfig" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "periodType" TEXT NOT NULL DEFAULT 'QUARTERLY',
    "periodStart" DATETIME,
    "periodEnd" DATETIME,
    "accumulateFlag" BOOLEAN NOT NULL DEFAULT false,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "RewardTier" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "minAmount" DECIMAL NOT NULL,
    "rewardAmount" DECIMAL NOT NULL,
    "expiryDate" DATETIME,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CompanyAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "shopifyCompanyId" TEXT NOT NULL,
    "name" TEXT,
    "primaryLocationId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "OrderFact" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL,
    "companyId" TEXT,
    "locationId" TEXT,
    "periodKey" TEXT NOT NULL,
    "fulfilledAmount" DECIMAL NOT NULL DEFAULT 0,
    "refundedAmount" DECIMAL NOT NULL DEFAULT 0,
    "productAmountNet" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" TEXT NOT NULL DEFAULT 'UNFULFILLED',
    "fulfilledAt" DATETIME,
    "lastEventId" TEXT,
    "lineItemsSnapshot" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "PeriodAccrual" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "accruedNetAmount" DECIMAL NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "lastRecomputedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "CreditIssuance" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "amount" DECIMAL NOT NULL,
    "expiryDate" DATETIME,
    "shopifyOwnerId" TEXT,
    "shopifyCreditTxnId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "issuedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "shop" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "receivedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE UNIQUE INDEX "CreditProgramConfig_shop_key" ON "CreditProgramConfig"("shop");

-- CreateIndex
CREATE INDEX "RewardTier_shop_sortOrder_idx" ON "RewardTier"("shop", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyAccount_shop_shopifyCompanyId_key" ON "CompanyAccount"("shop", "shopifyCompanyId");

-- CreateIndex
CREATE INDEX "OrderFact_shop_companyId_periodKey_idx" ON "OrderFact"("shop", "companyId", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "OrderFact_shop_shopifyOrderId_key" ON "OrderFact"("shop", "shopifyOrderId");

-- CreateIndex
CREATE INDEX "PeriodAccrual_shop_periodKey_idx" ON "PeriodAccrual"("shop", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "PeriodAccrual_shop_companyId_periodKey_key" ON "PeriodAccrual"("shop", "companyId", "periodKey");

-- CreateIndex
CREATE INDEX "CreditIssuance_shop_companyId_periodKey_idx" ON "CreditIssuance"("shop", "companyId", "periodKey");

-- CreateIndex
CREATE UNIQUE INDEX "CreditIssuance_shop_shopifyCreditTxnId_key" ON "CreditIssuance"("shop", "shopifyCreditTxnId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEvent_shop_eventId_key" ON "WebhookEvent"("shop", "eventId");
