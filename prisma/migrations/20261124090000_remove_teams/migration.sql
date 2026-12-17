BEGIN;

-- Teams are removed; a reminder targets all active users or a custom participant list.
-- A leftover 'team' reminder would otherwise be silently skipped by the scheduler
-- and misreported as all_active, so turn it off and move it to 'custom'
-- Review the explicit participant list before re-enabling the reminder.
UPDATE "reminder_definitions"
SET "target" = 'custom', "is_active" = false
WHERE "target" = 'team';

ALTER TABLE "reminder_definitions" DROP CONSTRAINT "reminder_definitions_team_id_fkey";
DROP INDEX "idx_reminder_definitions_team";
ALTER TABLE "reminder_definitions" DROP COLUMN "team_id";

DROP TABLE "team_members";
DROP TABLE "teams";

COMMIT;
