-- CreateTable: teams
CREATE TABLE "teams" (
  "id"         TEXT NOT NULL,
  "name"       TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateTable: team_members
CREATE TABLE "team_members" (
  "team_id"    TEXT NOT NULL,
  "phone"      TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "team_members_pkey" PRIMARY KEY ("team_id", "phone")
);

CREATE INDEX "idx_team_members_phone" ON "team_members" ("phone");

ALTER TABLE "team_members"
  ADD CONSTRAINT "team_members_team_id_fkey"
  FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "team_members"
  ADD CONSTRAINT "team_members_phone_fkey"
  FOREIGN KEY ("phone") REFERENCES "users"("phone") ON DELETE CASCADE ON UPDATE CASCADE;

-- AlterTable: reminder_definitions add team_id
ALTER TABLE "reminder_definitions"
  ADD COLUMN "team_id" TEXT;

CREATE INDEX "idx_reminder_definitions_team" ON "reminder_definitions" ("team_id");

ALTER TABLE "reminder_definitions"
  ADD CONSTRAINT "reminder_definitions_team_id_fkey"
  FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;
