-- CreateEnum
CREATE TYPE "ContactTrust" AS ENUM ('cold', 'verified');

-- AlterTable
ALTER TABLE "users"
  ADD COLUMN "contact_trust" "ContactTrust" NOT NULL DEFAULT 'cold',
  ADD COLUMN "verified_at" TIMESTAMPTZ(6);

-- Classify existing users with recorded confirmation/interaction history as verified contacts.
-- Users without prior interaction and newly synced Menara employees remain cold contacts.
UPDATE "users" u
SET "contact_trust" = 'verified',
    "verified_at" = COALESCE(
      (SELECT MIN(rc."created_at") FROM "reminder_completion" rc WHERE rc."phone" = u."phone"),
      (SELECT MIN(al."created_at") FROM "attendance_log" al WHERE al."phone" = u."phone"),
      NOW()
    )
WHERE EXISTS (SELECT 1 FROM "reminder_completion" rc WHERE rc."phone" = u."phone")
   OR EXISTS (SELECT 1 FROM "attendance_log" al WHERE al."phone" = u."phone");
