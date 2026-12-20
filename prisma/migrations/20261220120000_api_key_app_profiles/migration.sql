-- Add per-application integration profile fields to api_keys
ALTER TABLE "api_keys"
  ADD COLUMN "app_code" TEXT,
  ADD COLUMN "app_label" TEXT,
  ADD COLUMN "default_callback_url" TEXT,
  ADD COLUMN "webhook_secret_enc" TEXT,
  ADD COLUMN "webhook_secret_updated_at" TIMESTAMPTZ(6);

-- Add optional topic to notifications and index created_by_api_key_id
ALTER TABLE "notifications"
  ADD COLUMN "topic" TEXT;

CREATE INDEX "idx_notifications_api_key" ON "notifications"("created_by_api_key_id");
