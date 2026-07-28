-- CreateEnum
CREATE TYPE "ImageType" AS ENUM ('PRODUCT_PHOTO', 'PRODUCT_MOCKUP', 'DESIGN_FILE', 'DESIGN_MOCKUP', 'PRODUCTION_PHOTO', 'PROOF_PHOTO', 'LOGO', 'OTHER');

-- AlterEnum
ALTER TYPE "ActivityAction" ADD VALUE 'PERMISSION_DENIED';

-- AlterEnum
ALTER TYPE "SubscriptionPlan" ADD VALUE 'STARTER';

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'ADMIN';

-- AlterTable
ALTER TABLE "order_items" ADD COLUMN "designFileUrl" TEXT,
ADD COLUMN "mockupImageUrl" TEXT,
ADD COLUMN "productionPhotoUrl" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN "designApproved" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "designApprovedAt" TIMESTAMP(3),
ADD COLUMN "designApprovedBy" TEXT;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN "customCSS" TEXT,
ADD COLUMN "customDomain" TEXT,
ADD COLUMN "emailFromAddress" TEXT,
ADD COLUMN "emailFromName" TEXT,
ADD COLUMN "faviconUrl" TEXT,
ADD COLUMN "maxCustomers" INTEGER NOT NULL DEFAULT 100,
ADD COLUMN "primaryColor" TEXT,
ADD COLUMN "secondaryColor" TEXT,
ADD COLUMN "settings" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN "storageLimit" INTEGER NOT NULL DEFAULT 524288000,
ADD COLUMN "subscriptionEndsAt" TIMESTAMP(3),
ADD COLUMN "trialEndsAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "users" ADD COLUMN "inviteAccepted" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN "inviteToken" TEXT,
ADD COLUMN "invitedBy" TEXT,
ADD COLUMN "isOrganizationOwner" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "images" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "thumbnailUrl" TEXT,
    "fileName" TEXT NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "mimeType" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "imageType" "ImageType" NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "alt" TEXT,
    "caption" TEXT,
    "displayOrder" INTEGER NOT NULL DEFAULT 0,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "designPlacement" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "garment_images" (
    "id" TEXT NOT NULL,
    "brand" TEXT NOT NULL,
    "styleNumber" TEXT NOT NULL,
    "color" TEXT NOT NULL,
    "frontUrl" TEXT NOT NULL,
    "backUrl" TEXT,
    "sideUrl" TEXT,
    "detailUrl" TEXT,
    "mockupFrontUrl" TEXT,
    "mockupBackUrl" TEXT,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "garment_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_invites" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "UserRole" NOT NULL DEFAULT 'STAFF',
    "token" TEXT NOT NULL,
    "invitedBy" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "organization_invites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_metrics" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "orderCount" INTEGER NOT NULL DEFAULT 0,
    "customerCount" INTEGER NOT NULL DEFAULT 0,
    "inventoryCount" INTEGER NOT NULL DEFAULT 0,
    "userCount" INTEGER NOT NULL DEFAULT 0,
    "storageUsed" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "usage_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "usage_events" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "metricType" TEXT NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 1,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "usage_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "billing_history" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "event" TEXT NOT NULL,
    "fromPlan" "SubscriptionPlan",
    "toPlan" "SubscriptionPlan",
    "stripeEventId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "billing_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "images_organizationId_entityType_entityId_idx" ON "images"("organizationId", "entityType", "entityId");
CREATE INDEX "images_organizationId_imageType_idx" ON "images"("organizationId", "imageType");
CREATE INDEX "garment_images_brand_styleNumber_idx" ON "garment_images"("brand", "styleNumber");
CREATE UNIQUE INDEX "garment_images_brand_styleNumber_color_key" ON "garment_images"("brand", "styleNumber", "color");
CREATE UNIQUE INDEX "organization_invites_token_key" ON "organization_invites"("token");
CREATE INDEX "organization_invites_organizationId_idx" ON "organization_invites"("organizationId");
CREATE INDEX "organization_invites_email_idx" ON "organization_invites"("email");
CREATE INDEX "usage_metrics_organizationId_idx" ON "usage_metrics"("organizationId");
CREATE UNIQUE INDEX "usage_metrics_organizationId_periodStart_key" ON "usage_metrics"("organizationId", "periodStart");
CREATE INDEX "usage_events_organizationId_metricType_createdAt_idx" ON "usage_events"("organizationId", "metricType", "createdAt");
CREATE INDEX "usage_events_organizationId_createdAt_idx" ON "usage_events"("organizationId", "createdAt");
CREATE UNIQUE INDEX "billing_history_stripeEventId_key" ON "billing_history"("stripeEventId");
CREATE INDEX "billing_history_organizationId_createdAt_idx" ON "billing_history"("organizationId", "createdAt" DESC);
CREATE INDEX "customers_organizationId_phone_idx" ON "customers"("organizationId", "phone");
CREATE INDEX "customers_organizationId_createdAt_idx" ON "customers"("organizationId", "createdAt" DESC);
CREATE INDEX "inventory_items_organizationId_category_idx" ON "inventory_items"("organizationId", "category");
CREATE INDEX "inventory_items_organizationId_quantityOnHand_idx" ON "inventory_items"("organizationId", "quantityOnHand");
CREATE INDEX "orders_organizationId_customerId_idx" ON "orders"("organizationId", "customerId");
CREATE INDEX "orders_organizationId_dueDate_idx" ON "orders"("organizationId", "dueDate");
CREATE INDEX "orders_orderNumber_idx" ON "orders"("orderNumber");
CREATE INDEX "purchase_orders_organizationId_vendorId_idx" ON "purchase_orders"("organizationId", "vendorId");
CREATE INDEX "shipments_organizationId_status_idx" ON "shipments"("organizationId", "status");
CREATE INDEX "shipments_organizationId_orderId_idx" ON "shipments"("organizationId", "orderId");
CREATE UNIQUE INDEX "users_inviteToken_key" ON "users"("inviteToken");

-- AddForeignKey
ALTER TABLE "images" ADD CONSTRAINT "images_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "organization_invites" ADD CONSTRAINT "organization_invites_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "usage_metrics" ADD CONSTRAINT "usage_metrics_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "billing_history" ADD CONSTRAINT "billing_history_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
