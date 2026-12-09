ALTER TABLE "ReturnRecord" ADD COLUMN "returnedQuantity" DECIMAL(16,3);
ALTER TABLE "ReturnRecord" ADD COLUMN "saleLineId" UUID;

ALTER TABLE "ReturnRecord"
  ADD CONSTRAINT "ReturnRecord_saleLineId_fkey"
  FOREIGN KEY ("saleLineId") REFERENCES "SaleLine"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "ReturnRecord_saleLineId_idx" ON "ReturnRecord"("saleLineId");
