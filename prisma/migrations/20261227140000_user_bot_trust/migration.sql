-- Per-bot contact trust (#122): record verification independently per (phone, bot_id).
-- Additive & repeatable: copies existing global verified users onto the original bot only.

CREATE TABLE IF NOT EXISTS "user_bot_trust" (
  "phone" TEXT NOT NULL,
  "bot_id" TEXT NOT NULL,
  "contact_trust" "ContactTrust" NOT NULL DEFAULT 'cold',
  "verified_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "user_bot_trust_pkey" PRIMARY KEY ("phone", "bot_id")
);

CREATE INDEX IF NOT EXISTS "idx_user_bot_trust_bot_trust"
  ON "user_bot_trust"("bot_id", "contact_trust");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_bot_trust_phone_fkey'
  ) THEN
    ALTER TABLE "user_bot_trust"
      ADD CONSTRAINT "user_bot_trust_phone_fkey"
      FOREIGN KEY ("phone") REFERENCES "users"("phone")
      ON DELETE CASCADE ON UPDATE NO ACTION;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'user_bot_trust_bot_id_fkey'
  ) THEN
    ALTER TABLE "user_bot_trust"
      ADD CONSTRAINT "user_bot_trust_bot_id_fkey"
      FOREIGN KEY ("bot_id") REFERENCES "whatsapp_bots"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
END $$;

-- Migrate existing verified employees to the original bot ONLY; any additional bot starts cold.
INSERT INTO "user_bot_trust" ("phone", "bot_id", "contact_trust", "verified_at", "created_at", "updated_at")
SELECT
  u."phone",
  orig."id",
  'verified'::"ContactTrust",
  COALESCE(u."verified_at", CURRENT_TIMESTAMP),
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "users" u
CROSS JOIN (
  SELECT "id"
  FROM "whatsapp_bots"
  WHERE "id" = 'bot_default' OR "session_id" = 'default'
  ORDER BY CASE WHEN "id" = 'bot_default' THEN 0 ELSE 1 END
  LIMIT 1
) orig
WHERE u."contact_trust" = 'verified'
ON CONFLICT ("phone", "bot_id") DO NOTHING;
