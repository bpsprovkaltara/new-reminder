-- Reminder operations dashboard: admin auth, API keys, reminder participants, audit

CREATE TABLE "admin_users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "admin_users_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_users_email_key" ON "admin_users"("email");

CREATE TABLE "admin_refresh_tokens" (
    "id" TEXT NOT NULL,
    "admin_user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "rotated_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "user_agent_hash" TEXT,
    "ip_hash" TEXT,
    CONSTRAINT "admin_refresh_tokens_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_admin_refresh_admin_user" ON "admin_refresh_tokens"("admin_user_id");
CREATE INDEX "idx_admin_refresh_token_hash" ON "admin_refresh_tokens"("token_hash");

ALTER TABLE "admin_refresh_tokens"
ADD CONSTRAINT "admin_refresh_tokens_admin_user_id_fkey"
FOREIGN KEY ("admin_user_id") REFERENCES "admin_users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "api_keys" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "key_prefix" TEXT NOT NULL,
    "key_hash" TEXT NOT NULL,
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "revoked_at" TIMESTAMP(3),
    "created_by_admin_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "api_keys_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_api_keys_prefix" ON "api_keys"("key_prefix");

ALTER TABLE "api_keys"
ADD CONSTRAINT "api_keys_created_by_admin_id_fkey"
FOREIGN KEY ("created_by_admin_id") REFERENCES "admin_users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "admin_audit_logs" (
    "id" TEXT NOT NULL,
    "actor_admin_id" TEXT,
    "actor_api_key_id" TEXT,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_audit_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "idx_admin_audit_created" ON "admin_audit_logs"("created_at");

CREATE TABLE "reminder_participants" (
    "reminder_id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_admin_id" TEXT,
    CONSTRAINT "reminder_participants_pkey" PRIMARY KEY ("reminder_id","phone")
);

CREATE INDEX "idx_reminder_participants_phone" ON "reminder_participants"("phone");

ALTER TABLE "reminder_participants"
ADD CONSTRAINT "reminder_participants_reminder_id_fkey"
FOREIGN KEY ("reminder_id") REFERENCES "reminder_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "reminder_participants"
ADD CONSTRAINT "reminder_participants_phone_fkey"
FOREIGN KEY ("phone") REFERENCES "users"("phone") ON DELETE CASCADE ON UPDATE CASCADE;
