-- AlterTable
ALTER TABLE "reminder_definitions"
ADD COLUMN "owner_phone" TEXT,
ADD COLUMN "unanswered_streak" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "auto_paused_at" TIMESTAMPTZ(6);

-- CreateIndex
CREATE INDEX "idx_reminder_definitions_scope_owner" ON "reminder_definitions"("scope", "owner_phone");

-- AddForeignKey
ALTER TABLE "reminder_definitions"
ADD CONSTRAINT "reminder_definitions_owner_phone_fkey"
FOREIGN KEY ("owner_phone") REFERENCES "users"("phone")
ON DELETE CASCADE ON UPDATE NO ACTION;
