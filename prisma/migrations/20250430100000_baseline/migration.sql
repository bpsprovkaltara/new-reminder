-- Baseline schema (matches legacy ensureSchema in database.ts)

CREATE TABLE IF NOT EXISTS users (
    phone TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    reminder_pagi TEXT NOT NULL DEFAULT '07:25',
    reminder_sore TEXT NOT NULL DEFAULT '16:05',
    uses_default_pagi BOOLEAN NOT NULL DEFAULT TRUE,
    uses_default_sore BOOLEAN NOT NULL DEFAULT TRUE,
    hari_kerja JSONB NOT NULL DEFAULT '[1,2,3,4,5]'::jsonb,
    max_followups INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sent_message_log (
    idempotency_key TEXT PRIMARY KEY,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS attendance_log (
    phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
    date TEXT NOT NULL,
    type TEXT NOT NULL,
    confirmed_at TEXT NOT NULL,
    method TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (phone, date, type)
);

CREATE TABLE IF NOT EXISTS reminder_definitions (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    time TEXT NOT NULL,
    days JSONB NOT NULL DEFAULT '[1,2,3,4,5]'::jsonb,
    message_template TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT 'all_active',
    max_followups INTEGER NOT NULL DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS reminder_completion (
    phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
    date TEXT NOT NULL,
    reminder_id TEXT NOT NULL REFERENCES reminder_definitions(id) ON DELETE CASCADE,
    confirmed_at TEXT NOT NULL,
    method TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (phone, date, reminder_id)
);

CREATE TABLE IF NOT EXISTS flow_state (
    phone TEXT PRIMARY KEY REFERENCES users(phone) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    data JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pending_reminder_context (
    phone TEXT PRIMARY KEY REFERENCES users(phone) ON DELETE CASCADE,
    date TEXT NOT NULL,
    reminder_id TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS auto_resend_state (
    phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
    date TEXT NOT NULL,
    reminder_id TEXT NOT NULL,
    followup_count INTEGER NOT NULL DEFAULT 0,
    max_followups INTEGER NOT NULL DEFAULT 1,
    next_run_at TEXT NOT NULL,
    name TEXT NOT NULL,
    reminder_title TEXT NOT NULL DEFAULT '',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (phone, date, reminder_id)
);

CREATE TABLE IF NOT EXISTS leave_requests (
    id BIGSERIAL PRIMARY KEY,
    phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS holidays (
    date TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_national BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rate_limit (
    id BIGSERIAL PRIMARY KEY,
    phone TEXT NOT NULL,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_phone_timestamp ON rate_limit (phone, timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_leave_requests_phone_status_dates ON leave_requests (phone, status, start_date, end_date);
CREATE INDEX IF NOT EXISTS idx_auto_resend_next_run ON auto_resend_state (next_run_at);

INSERT INTO settings (key, value)
VALUES ('default_reminder_pagi', '07:25')
ON CONFLICT (key) DO NOTHING;

INSERT INTO settings (key, value)
VALUES ('default_reminder_sore', '16:05')
ON CONFLICT (key) DO NOTHING;

INSERT INTO reminder_definitions (id, title, time, days, message_template, target, max_followups, is_active)
VALUES
    ('absen_pagi', 'Absen Pagi', '07:25', '[1,2,3,4,5]'::jsonb, 'Reminder {title} untuk {name}.
Balas 1 jika sudah selesai.', 'all_active', 1, TRUE),
    ('absen_sore', 'Absen Sore', '16:05', '[1,2,3,4,5]'::jsonb, 'Reminder {title} untuk {name}.
Balas 1 jika sudah selesai.', 'all_active', 1, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO reminder_completion (phone, date, reminder_id, confirmed_at, method)
SELECT
    phone,
    date,
    CASE
        WHEN type = 'pagi' THEN 'absen_pagi'
        WHEN type = 'sore' THEN 'absen_sore'
        ELSE type
    END AS reminder_id,
    confirmed_at,
    method
FROM attendance_log
ON CONFLICT (phone, date, reminder_id) DO NOTHING;
