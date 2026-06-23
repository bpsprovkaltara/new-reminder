-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'EXPIRED');

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'QUEUED',
    "bull_job_id" TEXT,
    "last_error" TEXT,
    "sent_at" TIMESTAMP(3),
    "idempotency_key" TEXT,
    "callback_url" TEXT,
    "callback_status" TEXT,
    "callback_attempts" INTEGER NOT NULL DEFAULT 0,
    "callbacked_at" TIMESTAMP(3),
    "created_by_api_key_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notifications_idempotency_key_key" ON "notifications"("idempotency_key");

-- CreateIndex
CREATE INDEX "idx_notifications_status_created" ON "notifications"("status", "created_at");

-- CreateIndex
CREATE INDEX "idx_notifications_phone_created" ON "notifications"("phone", "created_at");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_phone_fkey" FOREIGN KEY ("phone") REFERENCES "users"("phone") ON DELETE CASCADE ON UPDATE CASCADE;
