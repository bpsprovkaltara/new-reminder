-- AlterTable
ALTER TABLE "users"
ADD COLUMN "deactivated_by_menara" BOOLEAN NOT NULL DEFAULT false;

-- Users the sync turned off before this column existed: inactive, and not eligible in Menara.
UPDATE "users" u
SET "deactivated_by_menara" = true
FROM "menara_pegawai" p
WHERE u."menara_pegawai_id" = p."id"
  AND NOT u."is_active"
  AND (
    p."deleted"
    OR p."status" <> 'AKTIF'
    -- Same rule as normalizePhone(): not a usable number.
    OR regexp_replace(coalesce(p."nomor_hp", ''), '[^0-9]', '', 'g') !~ '^(0|62)[0-9]{8,13}$'
  );
