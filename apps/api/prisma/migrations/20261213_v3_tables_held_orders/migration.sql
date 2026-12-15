-- CHRISTO CAFE V3: tables and held (open) bills, settings, administrator idle sign-out.
-- Additive only: no existing table, column or row is removed or changed.

CREATE TYPE "HeldOrderStatus" AS ENUM ('OPEN', 'PAID', 'CANCELLED');

ALTER TABLE "Session" ADD COLUMN "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Sale" ADD COLUMN "tableNumber" INTEGER;

CREATE TABLE "HeldOrder" (
    "id" UUID NOT NULL,
    "orderNumber" SERIAL NOT NULL,
    "label" VARCHAR(120),
    "tableNumber" INTEGER,
    "orderType" "OrderType" NOT NULL DEFAULT 'DINE_IN',
    "note" VARCHAR(500),
    "lines" JSONB NOT NULL,
    "totalMinor" INTEGER NOT NULL,
    "status" "HeldOrderStatus" NOT NULL DEFAULT 'OPEN',
    "createdBy" UUID NOT NULL,
    "updatedBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3),
    "closedBy" UUID,
    "saleId" UUID,
    "cancelReason" VARCHAR(500),
    CONSTRAINT "HeldOrder_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "HeldOrder_totalMinor_check" CHECK ("totalMinor" >= 0)
);
CREATE UNIQUE INDEX "HeldOrder_orderNumber_key" ON "HeldOrder"("orderNumber");
CREATE UNIQUE INDEX "HeldOrder_saleId_key" ON "HeldOrder"("saleId");
CREATE INDEX "HeldOrder_status_createdAt_idx" ON "HeldOrder"("status", "createdAt");
ALTER TABLE "HeldOrder" ADD CONSTRAINT "HeldOrder_createdBy_fkey" FOREIGN KEY ("createdBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "AppSetting" (
    "key" VARCHAR(64) NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,
    CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key")
);
