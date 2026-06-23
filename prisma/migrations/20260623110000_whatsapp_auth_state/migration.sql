-- Create table to persist Baileys WhatsApp authentication state in Postgres,
-- enabling session survival across container redeploys.
CREATE TABLE "whatsapp_auth_state" (
    "session_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "data" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "whatsapp_auth_state_pkey" PRIMARY KEY ("session_id","key")
);
