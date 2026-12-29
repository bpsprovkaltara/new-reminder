-- AlterTable
ALTER TABLE "users"
ADD COLUMN "deactivated_by_menara" BOOLEAN NOT NULL DEFAULT false;

-- Users the sync turned off before this column existed: inactive, and not eligible in Menara.
UPDATE "users" u
SET "deactivated_by_menara" = true
FROM "menara_pegawai" p
WHERE u."menara_pegawai_id" = p."id"
  AND NOT u."is_active"
  AND (p."deleted" OR p."status" <> 'AKTIF' OR p."nomor_hp" IS NULL);
