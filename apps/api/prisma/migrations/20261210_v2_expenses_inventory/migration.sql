-- CHRISTO CAFE V2: expenses, simplified inventory fields, supplier/purchase notes.
-- Additive only: no existing table, column or row is removed or changed.

ALTER TYPE "MovementSource" ADD VALUE IF NOT EXISTS 'STOCK_IN';
ALTER TYPE "MovementSource" ADD VALUE IF NOT EXISTS 'STOCK_OUT';

ALTER TABLE "InventoryItem" ADD COLUMN "category" VARCHAR(80);
ALTER TABLE "InventoryItem" ADD COLUMN "notes" VARCHAR(500);
ALTER TABLE "Supplier" ADD COLUMN "suppliedItems" VARCHAR(500);
ALTER TABLE "Purchase" ADD COLUMN "notes" VARCHAR(500);

CREATE TABLE "ExpenseCategory" (
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExpenseCategory_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ExpenseCategory_name_key" ON "ExpenseCategory"("name");

CREATE TABLE "Expense" (
    "id" UUID NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "description" VARCHAR(500) NOT NULL,
    "categoryId" UUID,
    "paymentMethod" "PaymentMethod",
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "shiftId" UUID,
    "recordedBy" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedBy" UUID,
    "deletedAt" TIMESTAMP(3),
    "deletedBy" UUID,
    "deleteReason" VARCHAR(500),
    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Expense_amountMinor_check" CHECK ("amountMinor" > 0)
);
CREATE INDEX "Expense_occurredAt_idx" ON "Expense"("occurredAt");
CREATE INDEX "Expense_shiftId_idx" ON "Expense"("shiftId");
CREATE INDEX "Expense_categoryId_idx" ON "Expense"("categoryId");
CREATE INDEX "Expense_deletedAt_occurredAt_idx" ON "Expense"("deletedAt", "occurredAt");

ALTER TABLE "Expense" ADD CONSTRAINT "Expense_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ExpenseCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_recordedBy_fkey" FOREIGN KEY ("recordedBy") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

INSERT INTO "ExpenseCategory" ("id", "name", "sortOrder") VALUES
    (gen_random_uuid(), 'Supplies', 1),
    (gen_random_uuid(), 'Utilities', 2),
    (gen_random_uuid(), 'Maintenance', 3),
    (gen_random_uuid(), 'Cleaning', 4),
    (gen_random_uuid(), 'Transportation', 5),
    (gen_random_uuid(), 'Equipment', 6),
    (gen_random_uuid(), 'Other', 7);
