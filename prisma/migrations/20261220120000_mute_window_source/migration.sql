-- CreateEnum
CREATE TYPE "MuteSource" AS ENUM ('self_service', 'menara_sync', 'admin');

-- AlterTable
ALTER TABLE "leave_requests"
  ADD COLUMN "source" "MuteSource" NOT NULL DEFAULT 'admin';

-- CreateIndex
CREATE INDEX "idx_leave_requests_phone_source_status"
  ON "leave_requests"("phone", "source", "status");
