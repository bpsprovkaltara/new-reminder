-- Rewrite pending_reminder_context to support multiple pending reminders per phone.
-- Runtime table; daily purge clears stale rows, so drop/recreate is acceptable.

DROP TABLE IF EXISTS "pending_reminder_context";

CREATE TABLE "pending_reminder_context" (
  "phone"       TEXT NOT NULL,
  "date"        TEXT NOT NULL,
  "reminder_id" TEXT NOT NULL,
  "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"  TIMESTAMP(3) NOT NULL,
  CONSTRAINT "pending_reminder_context_pkey" PRIMARY KEY ("phone", "date", "reminder_id")
);

CREATE INDEX "idx_pending_phone_date_created"
  ON "pending_reminder_context" ("phone", "date", "created_at");
