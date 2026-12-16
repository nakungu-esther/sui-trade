-- Step 10: notifications, preferences, and delivery tracking.
-- Adapts the existing notifications table instead of creating a second one.
-- Existing rows keep their content: body becomes message, ACCOUNT_CREATED becomes account.created.

CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'EMAIL');
CREATE TYPE "NotificationStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');
CREATE TYPE "NotificationDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SKIPPED');

ALTER TABLE "notifications" RENAME COLUMN "body" TO "message";
ALTER TABLE "notifications"
  ADD COLUMN "business_id" UUID,
  ADD COLUMN "channel" "NotificationChannel" NOT NULL DEFAULT 'IN_APP',
  ADD COLUMN "status" "NotificationStatus" NOT NULL DEFAULT 'DELIVERED',
  ADD COLUMN "reference_type" TEXT,
  ADD COLUMN "reference_id" TEXT,
  ADD COLUMN "event_key" TEXT,
  ADD COLUMN "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE "notifications"
SET "type" = 'account.created', "event_key" = 'account.created:' || "user_id"::text
WHERE "type" = 'ACCOUNT_CREATED';

UPDATE "notifications" SET "event_key" = 'legacy:' || "id"::text WHERE "event_key" IS NULL;

ALTER TABLE "notifications" ALTER COLUMN "event_key" SET NOT NULL;
-- Prisma sets updated_at on write. The default was only for the backfill.
ALTER TABLE "notifications" ALTER COLUMN "updated_at" DROP DEFAULT;

CREATE UNIQUE INDEX "notifications_user_id_event_key_key" ON "notifications"("user_id", "event_key");
CREATE INDEX "notifications_user_id_channel_created_at_idx" ON "notifications"("user_id", "channel", "created_at" DESC);
CREATE INDEX "notifications_user_id_type_idx" ON "notifications"("user_id", "type");
CREATE INDEX "notifications_business_id_idx" ON "notifications"("business_id");
CREATE INDEX "notifications_reference_type_reference_id_idx" ON "notifications"("reference_type", "reference_id");

ALTER TABLE "notifications" ADD CONSTRAINT "notifications_business_id_fkey"
  FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "email_enabled" BOOLEAN NOT NULL DEFAULT true,
    "in_app_enabled" BOOLEAN NOT NULL DEFAULT true,
    "payment_alerts" BOOLEAN NOT NULL DEFAULT true,
    "invoice_alerts" BOOLEAN NOT NULL DEFAULT true,
    "settlement_alerts" BOOLEAN NOT NULL DEFAULT true,
    "reconciliation_alerts" BOOLEAN NOT NULL DEFAULT true,
    "security_alerts" BOOLEAN NOT NULL DEFAULT true,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "notification_preferences_user_id_key" ON "notification_preferences"("user_id");

ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "notification_id" UUID NOT NULL,
    "channel" "NotificationChannel" NOT NULL,
    "provider" TEXT NOT NULL,
    "provider_reference" TEXT,
    "status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "last_attempt_at" TIMESTAMPTZ(6),
    "next_attempt_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_until" TIMESTAMPTZ(6),
    "failure_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "notification_deliveries_notification_id_channel_key" ON "notification_deliveries"("notification_id", "channel");
CREATE INDEX "notification_deliveries_status_next_attempt_at_idx" ON "notification_deliveries"("status", "next_attempt_at");

ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_notification_id_fkey"
  FOREIGN KEY ("notification_id") REFERENCES "notifications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_attempt_count_nonnegative"
  CHECK ("attempt_count" >= 0);
