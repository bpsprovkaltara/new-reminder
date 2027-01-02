-- Additive sender-bot bindings across definitions, API keys, deliveries, notifications, follow-up state, and pending contexts.
ALTER TABLE "reminder_definitions" ADD COLUMN IF NOT EXISTS "bot_id" TEXT;
ALTER TABLE "api_keys" ADD COLUMN IF NOT EXISTS "bot_id" TEXT;
ALTER TABLE "reminder_deliveries" ADD COLUMN IF NOT EXISTS "bot_id" TEXT;
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "bot_id" TEXT;
ALTER TABLE "auto_resend_state" ADD COLUMN IF NOT EXISTS "bot_id" TEXT;
ALTER TABLE "pending_reminder_context" ADD COLUMN IF NOT EXISTS "bot_id" TEXT;

-- Indexes
CREATE INDEX IF NOT EXISTS "idx_reminder_definitions_bot_id" ON "reminder_definitions"("bot_id");
CREATE INDEX IF NOT EXISTS "idx_api_keys_bot_id" ON "api_keys"("bot_id");
CREATE INDEX IF NOT EXISTS "idx_reminder_deliveries_bot_created" ON "reminder_deliveries"("bot_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_notifications_bot_created" ON "notifications"("bot_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_auto_resend_bot_id" ON "auto_resend_state"("bot_id");
CREATE INDEX IF NOT EXISTS "idx_pending_bot_phone_date" ON "pending_reminder_context"("bot_id", "phone", "date");

-- Foreign keys (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reminder_definitions_bot_id_fkey') THEN
    ALTER TABLE "reminder_definitions"
      ADD CONSTRAINT "reminder_definitions_bot_id_fkey"
      FOREIGN KEY ("bot_id") REFERENCES "whatsapp_bots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'api_keys_bot_id_fkey') THEN
    ALTER TABLE "api_keys"
      ADD CONSTRAINT "api_keys_bot_id_fkey"
      FOREIGN KEY ("bot_id") REFERENCES "whatsapp_bots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'reminder_deliveries_bot_id_fkey') THEN
    ALTER TABLE "reminder_deliveries"
      ADD CONSTRAINT "reminder_deliveries_bot_id_fkey"
      FOREIGN KEY ("bot_id") REFERENCES "whatsapp_bots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notifications_bot_id_fkey') THEN
    ALTER TABLE "notifications"
      ADD CONSTRAINT "notifications_bot_id_fkey"
      FOREIGN KEY ("bot_id") REFERENCES "whatsapp_bots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'auto_resend_state_bot_id_fkey') THEN
    ALTER TABLE "auto_resend_state"
      ADD CONSTRAINT "auto_resend_state_bot_id_fkey"
      FOREIGN KEY ("bot_id") REFERENCES "whatsapp_bots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pending_reminder_context_bot_id_fkey') THEN
    ALTER TABLE "pending_reminder_context"
      ADD CONSTRAINT "pending_reminder_context_bot_id_fkey"
      FOREIGN KEY ("bot_id") REFERENCES "whatsapp_bots"("id") ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
END $$;

-- Repeatable backfill: bind existing unbound rows to the original bot identity once.
DO $$
DECLARE
  v_original_bot_id TEXT;
BEGIN
  SELECT "id" INTO v_original_bot_id
  FROM "whatsapp_bots"
  WHERE "id" = 'bot_default'
  LIMIT 1;

  IF v_original_bot_id IS NULL THEN
    SELECT "primary_bot_id" INTO v_original_bot_id
    FROM "whatsapp_sender_config"
    WHERE "id" = 'default'
    LIMIT 1;
  END IF;

  IF v_original_bot_id IS NULL THEN
    SELECT "id" INTO v_original_bot_id
    FROM "whatsapp_bots"
    ORDER BY "created_at" ASC, "id" ASC
    LIMIT 1;
  END IF;

  IF v_original_bot_id IS NOT NULL THEN
    UPDATE "reminder_definitions" SET "bot_id" = v_original_bot_id WHERE "bot_id" IS NULL;
    UPDATE "api_keys" SET "bot_id" = v_original_bot_id WHERE "bot_id" IS NULL;
    UPDATE "reminder_deliveries" SET "bot_id" = v_original_bot_id WHERE "bot_id" IS NULL;
    UPDATE "notifications" SET "bot_id" = v_original_bot_id WHERE "bot_id" IS NULL;
    UPDATE "auto_resend_state" SET "bot_id" = v_original_bot_id WHERE "bot_id" IS NULL;
    UPDATE "pending_reminder_context" SET "bot_id" = v_original_bot_id WHERE "bot_id" IS NULL;
  END IF;
END $$;
