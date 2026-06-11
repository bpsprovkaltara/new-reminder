-- Migration: notification_api
-- Adds: externalId to users, lastUsedAt+rateLimitMax to api_keys, Notification model

-- Add externalId to users
ALTER TABLE "users" ADD COLUMN "external_id" TEXT;
CREATE UNIQUE INDEX "users_external_id_key" ON "users"("external_id");

-- Add lastUsedAt and rateLimitMax to api_keys
ALTER TABLE "api_keys" ADD COLUMN "last_used_at" TIMESTAMP(3);
ALTER TABLE "api_keys" ADD COLUMN "rate_limit_max" INTEGER;

-- Create enums
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED');
CREATE TYPE "WebhookStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');

-- Create notifications table
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "api_key_id" TEXT,
    "phone" TEXT NOT NULL,
    "external_id" TEXT,
    "ref" TEXT,
    "message" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "bull_job_id" TEXT,
    "last_error" VARCHAR(4000),
    "sent_at" TIMESTAMP(3),
    "webhook_url" TEXT,
    "webhook_secret" TEXT,
    "webhook_status" "WebhookStatus",
    "webhook_attempts" INTEGER NOT NULL DEFAULT 0,
    "webhook_last_at" TIMESTAMP(3),
    "webhook_last_error" VARCHAR(2000),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- Create indexes for notifications
CREATE INDEX "idx_notifications_phone_created" ON "notifications"("phone", "created_at");
CREATE INDEX "idx_notifications_api_key_created" ON "notifications"("api_key_id", "created_at");
CREATE INDEX "idx_notifications_status_created" ON "notifications"("status", "created_at");
