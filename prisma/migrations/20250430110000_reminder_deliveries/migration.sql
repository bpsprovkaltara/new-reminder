-- Outbound reminder audit rows (one per queued send)

CREATE TYPE "ReminderDeliveryKind" AS ENUM ('INITIAL', 'FOLLOWUP');

CREATE TYPE "ReminderDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SKIPPED', 'EXPIRED');

CREATE TABLE reminder_deliveries (
    id TEXT PRIMARY KEY,
    phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
    date TEXT NOT NULL,
    reminder_id TEXT NOT NULL,
    kind "ReminderDeliveryKind" NOT NULL,
    followup_seq INTEGER,
    slot_time TEXT NOT NULL,
    status "ReminderDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    bull_job_id TEXT,
    last_error TEXT,
    skip_reason TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_reminder_deliveries_phone_date_reminder ON reminder_deliveries(phone, date, reminder_id);
CREATE INDEX idx_reminder_deliveries_status_created ON reminder_deliveries(status, created_at);
