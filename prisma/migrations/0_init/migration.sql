-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditProgramConfig" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "periodType" TEXT NOT NULL DEFAULT 'QUARTERLY',
    "periodStart" TIMESTAMP(3),
    "periodEnd" TIMESTAMP(3),
    "accumulateFlag" BOOLEAN NOT NULL DEFAULT false,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "backfilledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditProgramConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RewardTier" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "minAmount" DECIMAL(65,30) NOT NULL,
    "rewardAmount" DECIMAL(65,30) NOT NULL,
    "expiryDate" TIMESTAMP(3),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RewardTier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyAccount" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "shopifyCompanyId" TEXT NOT NULL,
    "name" TEXT,
    "primaryLocationId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompanyAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderFact" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL,
    "companyId" TEXT,
    "locationId" TEXT,
    "periodKey" TEXT NOT NULL,
    "fulfilledAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "refundedAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "productAmountNet" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "status" TEXT NOT NULL DEFAULT 'UNFULFILLED',
    "fulfilledAt" TIMESTAMP(3),
    "lastEventId" TEXT,
    "lineItemsSnapshot" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderFact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodAccrual" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "accruedNetAmount" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "lastRecomputedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PeriodAccrual_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CreditIssuance" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "periodKey" TEXT NOT NULL,
    "tierId" TEXT NOT NULL,
    "amount" DECIMAL(65,30) NOT NULL,
    "expiryDate" TIMESTAMP(3),
    "shopifyOwnerId" TEXT,
    "shopifyCreditTxnId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "issuedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditIssuance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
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
