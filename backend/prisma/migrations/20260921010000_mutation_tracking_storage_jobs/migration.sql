ALTER TABLE "orders" ADD COLUMN "trackingTokenHash" TEXT;
CREATE UNIQUE INDEX "orders_trackingTokenHash_key" ON "orders"("trackingTokenHash");

ALTER TABLE "images"
  ADD COLUMN "storageKey" TEXT,
  ADD COLUMN "thumbnailStorageKey" TEXT,
  ADD COLUMN "storedBytes" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "mutation_receipts" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "organizationId" TEXT NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "userId" TEXT NOT NULL,
  "requestKey" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "statusCode" INTEGER,
  "response" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3)
);
CREATE UNIQUE INDEX "mutation_receipts_organizationId_userId_requestKey_key"
  ON "mutation_receipts"("organizationId", "userId", "requestKey");

CREATE TABLE "scheduled_job_runs" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completedAt" TIMESTAMP(3),
  "failure" TEXT
);
