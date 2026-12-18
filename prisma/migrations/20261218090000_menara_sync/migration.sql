-- Roster of every Menara pegawai (phone or not); users link here once Menara has a valid phone.
CREATE TABLE "menara_pegawai" (
    "id" TEXT NOT NULL,
    "nip" TEXT NOT NULL,
    "nama_lengkap" TEXT NOT NULL,
    "jabatan" TEXT,
    "unit_kerja" TEXT,
    "status" TEXT NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    "nomor_hp" TEXT,
    "menara_updated_at" TIMESTAMPTZ(6),
    "synced_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "menara_pegawai_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "menara_pegawai_nip_idx" ON "menara_pegawai"("nip");

-- Local users (dashboard, CSV, WhatsApp) keep NULL.
ALTER TABLE "users" ADD COLUMN "menara_pegawai_id" TEXT;
CREATE UNIQUE INDEX "users_menara_pegawai_id_key" ON "users"("menara_pegawai_id");
ALTER TABLE "users" ADD CONSTRAINT "users_menara_pegawai_id_fkey"
  FOREIGN KEY ("menara_pegawai_id") REFERENCES "menara_pegawai"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
