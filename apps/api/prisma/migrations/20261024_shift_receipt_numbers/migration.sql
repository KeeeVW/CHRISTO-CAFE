ALTER TABLE "Sale" ADD COLUMN "receiptNumber" INTEGER;

WITH numbered_sales AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "shiftId"
      ORDER BY "occurredAt", "recordedAt", "id"
    )::INTEGER AS "receiptNumber"
  FROM "Sale"
)
UPDATE "Sale" AS sale
SET "receiptNumber" = numbered_sales."receiptNumber"
FROM numbered_sales
WHERE sale."id" = numbered_sales."id";

ALTER TABLE "Sale" ALTER COLUMN "receiptNumber" SET NOT NULL;
CREATE UNIQUE INDEX "Sale_shiftId_receiptNumber_key" ON "Sale"("shiftId", "receiptNumber");

CREATE TABLE "ReceiptSequence" (
  "shiftId" UUID NOT NULL,
  "nextNumber" INTEGER NOT NULL,
  CONSTRAINT "ReceiptSequence_pkey" PRIMARY KEY ("shiftId"),
  CONSTRAINT "ReceiptSequence_shiftId_fkey"
    FOREIGN KEY ("shiftId") REFERENCES "Shift"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "ReceiptSequence" ("shiftId", "nextNumber")
SELECT "shiftId", MAX("receiptNumber") + 1
FROM "Sale"
GROUP BY "shiftId";
