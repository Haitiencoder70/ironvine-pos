ALTER TABLE "organizations" ALTER COLUMN "storageLimit" TYPE DOUBLE PRECISION;
ALTER TABLE "orders"
  ADD COLUMN "paymentMethod" TEXT,
  ADD COLUMN "paymentReference" TEXT,
  ADD COLUMN "cardAmount" DECIMAL(10,2),
  ADD COLUMN "amountTendered" DECIMAL(10,2);
