-- CreateEnum (idempotent)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'WhatsappBotStatus') THEN
    CREATE TYPE "WhatsappBotStatus" AS ENUM ('pending_pairing', 'active', 'disabled');
  END IF;
END $$;

-- CreateTable: whatsapp_bots
CREATE TABLE IF NOT EXISTS "whatsapp_bots" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "session_id" TEXT NOT NULL,
  "phone" TEXT,
  "status" "WhatsappBotStatus" NOT NULL DEFAULT 'pending_pairing',
  "paired_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "whatsapp_bots_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_bots_session_id_key" ON "whatsapp_bots"("session_id");
CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_bots_phone_key" ON "whatsapp_bots"("phone");

-- CreateTable: whatsapp_sender_config (singleton primary-bot reference)
CREATE TABLE IF NOT EXISTS "whatsapp_sender_config" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "primary_bot_id" TEXT NOT NULL,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "whatsapp_sender_config_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "whatsapp_sender_config_singleton_chk" CHECK ("id" = 'default')
);

CREATE UNIQUE INDEX IF NOT EXISTS "whatsapp_sender_config_primary_bot_id_key" ON "whatsapp_sender_config"("primary_bot_id");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'whatsapp_sender_config_primary_bot_id_fkey'
  ) THEN
    ALTER TABLE "whatsapp_sender_config"
      ADD CONSTRAINT "whatsapp_sender_config_primary_bot_id_fkey"
      FOREIGN KEY ("primary_bot_id") REFERENCES "whatsapp_bots"("id")
      ON DELETE RESTRICT ON UPDATE NO ACTION;
  END IF;
END $$;

-- Additive, repeatable adoption of the existing WhatsApp account as the sole primary bot.
DO $$
DECLARE
  v_session_id TEXT;
  v_creds_raw TEXT;
  v_creds_json JSONB;
  v_raw_jid TEXT;
  v_digits TEXT;
  v_phone TEXT := NULL;
  v_status "WhatsappBotStatus" := 'pending_pairing';
  v_paired_at TIMESTAMPTZ(6) := NULL;
  v_bot_id TEXT;
BEGIN
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM "whatsapp_auth_state" WHERE "session_id" = 'default') THEN 'default'
    ELSE COALESCE((SELECT MIN("session_id") FROM "whatsapp_auth_state"), 'default')
  END
  INTO v_session_id;

  SELECT "data"
  INTO v_creds_raw
  FROM "whatsapp_auth_state"
  WHERE "session_id" = v_session_id AND "key" = 'creds'
  LIMIT 1;

  IF v_creds_raw IS NOT NULL THEN
    BEGIN
      v_creds_json := v_creds_raw::jsonb;
      v_raw_jid := v_creds_json -> 'me' ->> 'id';
      IF v_raw_jid IS NOT NULL AND length(trim(v_raw_jid)) > 0 THEN
        v_digits := regexp_replace(split_part(split_part(v_raw_jid, '@', 1), ':', 1), '[^0-9]', '', 'g');
        IF left(v_digits, 1) = '0' THEN
          v_digits := '62' || substring(v_digits FROM 2);
        END IF;
        IF length(v_digits) >= 8 THEN
          v_phone := v_digits;
          v_status := 'active';
          v_paired_at := CURRENT_TIMESTAMP;
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      v_phone := NULL;
      v_status := 'pending_pairing';
      v_paired_at := NULL;
    END;
  END IF;

  INSERT INTO "whatsapp_bots" ("id", "name", "session_id", "phone", "status", "paired_at", "created_at", "updated_at")
  VALUES ('bot_default', 'Bot Utama', v_session_id, v_phone, v_status, v_paired_at, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
  ON CONFLICT ("session_id") DO NOTHING;

  SELECT "id" INTO v_bot_id
  FROM "whatsapp_bots"
  WHERE "session_id" = v_session_id
  LIMIT 1;

  IF v_bot_id IS NOT NULL THEN
    INSERT INTO "whatsapp_sender_config" ("id", "primary_bot_id", "updated_at")
    VALUES ('default', v_bot_id, CURRENT_TIMESTAMP)
    ON CONFLICT ("id") DO NOTHING;
  END IF;
END $$;
