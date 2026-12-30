ALTER TABLE "admin_users"
  ALTER COLUMN "password_hash" DROP NOT NULL,
  ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "menara_pegawai_id" TEXT,
  ADD CONSTRAINT "admin_users_menara_pegawai_id_fkey" FOREIGN KEY ("menara_pegawai_id")
    REFERENCES "menara_pegawai"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE UNIQUE INDEX "admin_users_menara_pegawai_id_key" ON "admin_users"("menara_pegawai_id");

ALTER TABLE "admin_refresh_tokens" ADD COLUMN "session_expires_at" TIMESTAMP(3);
