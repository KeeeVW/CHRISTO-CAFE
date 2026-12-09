CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'INSTAPAY');

ALTER TABLE "Sale"
ADD COLUMN "paymentMethod" "PaymentMethod",
ADD COLUMN "customerName" VARCHAR(120);

ALTER TABLE "Product"
ALTER COLUMN "basePriceMinor" DROP NOT NULL;
