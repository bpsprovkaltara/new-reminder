-- CreateEnum
CREATE TYPE "ReminderScope" AS ENUM ('organization', 'personal');

-- CreateEnum
CREATE TYPE "ReminderScheduleType" AS ENUM ('once', 'weekly', 'monthly');

-- CreateEnum
CREATE TYPE "ReminderAckMode" AS ENUM ('any_reply', 'keyword', 'none');

-- CreateEnum
CREATE TYPE "ReminderFollowupStrategy" AS ENUM ('none', 'periodic', 'progressive');

-- AlterTable: reminder_definitions
ALTER TABLE "reminder_definitions"
  ADD COLUMN "scope" "ReminderScope" NOT NULL DEFAULT 'organization',
  ADD COLUMN "schedule_type" "ReminderScheduleType" NOT NULL DEFAULT 'weekly',
  ADD COLUMN "once_date" TEXT,
  ADD COLUMN "monthly_day_rule" TEXT,
  ADD COLUMN "followup_template" TEXT,
  ADD COLUMN "confirmed_template" TEXT,
  ADD COLUMN "ack_mode" "ReminderAckMode",
  ADD COLUMN "ack_keywords" JSONB,
  ADD COLUMN "followup_strategy" "ReminderFollowupStrategy",
  ADD COLUMN "followup_interval_minutes" INTEGER,
  ADD COLUMN "followup_intervals" JSONB,
  ADD COLUMN "respect_holidays" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "respect_working_days" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "respect_mute" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable: reminder_deliveries
ALTER TABLE "reminder_deliveries"
  ADD COLUMN "wa_message_id" TEXT;

-- AlterTable: pending_reminder_context
ALTER TABLE "pending_reminder_context"
  ADD COLUMN "wa_message_id" TEXT;

-- CreateIndex
CREATE INDEX "idx_reminder_definitions_active_time" ON "reminder_definitions"("is_active", "time");

-- CreateIndex
CREATE INDEX "idx_reminder_deliveries_wa_message_id" ON "reminder_deliveries"("wa_message_id");

-- CreateIndex
CREATE INDEX "idx_pending_phone_date_wa_msgid" ON "pending_reminder_context"("phone", "date", "wa_message_id");

-- Backfill any legacy attendance_log entries into reminder_completion so completion tracking is consolidated.
INSERT INTO "reminder_completion" ("phone", "date", "reminder_id", "confirmed_at", "method", "created_at")
SELECT
  al."phone",
  al."date",
  CASE
    WHEN al."type" = 'pagi' THEN 'absen_pagi'
    WHEN al."type" = 'sore' THEN 'absen_sore'
    ELSE al."type"
  END AS "reminder_id",
  al."confirmed_at",
  al."method",
  al."created_at"
FROM "attendance_log" al
INNER JOIN "reminder_definitions" rd
  ON rd."id" = CASE
    WHEN al."type" = 'pagi' THEN 'absen_pagi'
    WHEN al."type" = 'sore' THEN 'absen_sore'
    ELSE al."type"
  END
ON CONFLICT ("phone", "date", "reminder_id") DO NOTHING;
