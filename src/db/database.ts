import { Pool } from 'pg';
import { env } from '../config/env';

let pool: Pool | null = null;
const memoryUsers = new Map<string, UserRow>();
const memoryReminderDefinitions = new Map<string, ReminderDefinition>();
const memoryFlows = new Map<string, FlowStateRecord>();
const rateLimitState = new Map<string, { count: number; resetAtMs: number }>();
const pendingReminderState = new Map<string, { reminder_id: string; date: string }>();
const attendanceState = new Map<string, ReminderCompletionRecord>();
const autoResendState = new Map<string, AutoResendRecord>();
const holidayState = new Map<string, { date: string; name: string; is_national: boolean }>();
const leaveState = new Map<number, LeaveRecord>();
const sentMessageState = new Set<string>();
let leaveCounter = 0;

export async function connect(): Promise<void> {
  if (!env.DATABASE_URL) {
    return;
  }
  pool = new Pool({ connectionString: env.DATABASE_URL });
  await pool.query('SELECT 1');
  await ensureSchema(pool);
}

export async function close(): Promise<void> {
  if (!pool) return;
  await pool.end();
  pool = null;
}

export type ActiveUser = { phone: string };
export type Role = 'user' | 'admin';
export type FlowKind = 'registration' | 'leave' | 'pause';
export type FlowStateRecord = {
  phone: string;
  kind: FlowKind;
  data: Record<string, unknown>;
  updatedAt: Date;
};
export type UserRow = {
  phone: string;
  name: string;
  role: Role;
  is_active: boolean;
  reminder_pagi?: string;
  reminder_sore?: string;
  hari_kerja?: string;
  max_followups?: number;
};
export type ReminderType = string;
export type AttendanceMethod = 'manual' | 'auto';
export type ReminderDefinition = {
  id: string;
  title: string;
  time: string;
  days: string;
  message_template: string;
  target: string;
  max_followups: number;
  is_active: boolean;
};
export type ReminderCompletionRecord = {
  phone: string;
  date: string;
  reminder_id: string;
  confirmed_at: string;
  method: AttendanceMethod;
};
export type AttendanceLogRecord = {
  phone: string;
  date: string;
  type: ReminderType;
  confirmed_at: string;
  method: AttendanceMethod;
};
export type AutoResendRecord = {
  phone: string;
  date: string;
  reminder_id?: string;
  type?: string;
  followup_count: number;
  max_followups: number;
  next_run_at: string;
  name: string;
  reminder_title?: string;
};
export type LeaveStatus = 'approved' | 'pending' | 'cancelled';
export type LeaveRecord = {
  id: number;
  phone: string;
  start_date: string;
  end_date: string;
  reason: string;
  status: LeaveStatus;
};
export type DefaultReminderResult = {
  oldDefault: string;
  newDefault: string;
  updatedCount: number;
};
export type UserStats = {
  totalUsers: number;
  activeUsers: number;
  onLeaveToday: number;
  completionSummary: Array<{ reminderId: string; title: string; count: number }>;
};

let defaultReminderPagi = '07:25';
let defaultReminderSore = '16:05';

function ensureMemoryReminderDefaults(): void {
  if (!memoryReminderDefinitions.has('absen_pagi')) {
    memoryReminderDefinitions.set('absen_pagi', {
      id: 'absen_pagi',
      title: 'Absen Pagi',
      time: defaultReminderPagi,
      days: JSON.stringify([1, 2, 3, 4, 5]),
      message_template: 'Reminder {title} untuk {name}.\nBalas 1 jika sudah selesai.',
      target: 'all_active',
      max_followups: 1,
      is_active: true,
    });
  }
  if (!memoryReminderDefinitions.has('absen_sore')) {
    memoryReminderDefinitions.set('absen_sore', {
      id: 'absen_sore',
      title: 'Absen Sore',
      time: defaultReminderSore,
      days: JSON.stringify([1, 2, 3, 4, 5]),
      message_template: 'Reminder {title} untuk {name}.\nBalas 1 jika sudah selesai.',
      target: 'all_active',
      max_followups: 1,
      is_active: true,
    });
  }
}

async function ensureSchema(activePool: Pool): Promise<void> {
  await activePool.query(`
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
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS sent_message_log (
      idempotency_key TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS attendance_log (
      phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
      date TEXT NOT NULL,
      type TEXT NOT NULL,
      confirmed_at TEXT NOT NULL,
      method TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (phone, date, type)
    )
  `);

  await activePool.query(`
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
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS reminder_completion (
      phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
      date TEXT NOT NULL,
      reminder_id TEXT NOT NULL REFERENCES reminder_definitions(id) ON DELETE CASCADE,
      confirmed_at TEXT NOT NULL,
      method TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (phone, date, reminder_id)
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS flow_state (
      phone TEXT PRIMARY KEY REFERENCES users(phone) ON DELETE CASCADE,
      kind TEXT NOT NULL,
      data JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS pending_reminder_context (
      phone TEXT PRIMARY KEY REFERENCES users(phone) ON DELETE CASCADE,
      date TEXT NOT NULL,
      reminder_id TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await activePool.query('ALTER TABLE pending_reminder_context ADD COLUMN IF NOT EXISTS reminder_id TEXT');
  await activePool.query(`
    UPDATE pending_reminder_context
    SET reminder_id = CASE
      WHEN reminder_id IS NOT NULL AND reminder_id <> '' THEN reminder_id
      WHEN type = 'pagi' THEN 'absen_pagi'
      WHEN type = 'sore' THEN 'absen_sore'
      ELSE COALESCE(type, 'absen_pagi')
    END
  `).catch(() => undefined);

  await activePool.query(`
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
    )
  `);
  await activePool.query('ALTER TABLE auto_resend_state ADD COLUMN IF NOT EXISTS reminder_id TEXT');
  await activePool.query('ALTER TABLE auto_resend_state ADD COLUMN IF NOT EXISTS reminder_title TEXT NOT NULL DEFAULT \'\'');
  await activePool.query(`
    UPDATE auto_resend_state
    SET reminder_id = CASE
      WHEN reminder_id IS NOT NULL AND reminder_id <> '' THEN reminder_id
      WHEN type = 'pagi' THEN 'absen_pagi'
      WHEN type = 'sore' THEN 'absen_sore'
      ELSE COALESCE(type, 'absen_pagi')
    END
  `).catch(() => undefined);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS leave_requests (
      id BIGSERIAL PRIMARY KEY,
      phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS holidays (
      date TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      is_national BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS rate_limit (
      id BIGSERIAL PRIMARY KEY,
      phone TEXT NOT NULL,
      timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await activePool.query(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  await activePool.query(`
    CREATE INDEX IF NOT EXISTS idx_rate_limit_phone_timestamp
    ON rate_limit (phone, timestamp DESC)
  `);

  await activePool.query(`
    CREATE INDEX IF NOT EXISTS idx_leave_requests_phone_status_dates
    ON leave_requests (phone, status, start_date, end_date)
  `);

  await activePool.query(`
    CREATE INDEX IF NOT EXISTS idx_auto_resend_next_run
    ON auto_resend_state (next_run_at)
  `);

  await activePool.query(
    `INSERT INTO settings (key, value)
     VALUES ('default_reminder_pagi', $1)
     ON CONFLICT (key) DO NOTHING`,
    [defaultReminderPagi],
  );

  await activePool.query(
    `INSERT INTO settings (key, value)
     VALUES ('default_reminder_sore', $1)
     ON CONFLICT (key) DO NOTHING`,
    [defaultReminderSore],
  );

  await activePool.query(
    `INSERT INTO reminder_definitions (id, title, time, days, message_template, target, max_followups, is_active)
     VALUES
       ('absen_pagi', 'Absen Pagi', $1, '[1,2,3,4,5]'::jsonb, 'Reminder {title} untuk {name}.\nBalas 1 jika sudah selesai.', 'all_active', 1, TRUE),
       ('absen_sore', 'Absen Sore', $2, '[1,2,3,4,5]'::jsonb, 'Reminder {title} untuk {name}.\nBalas 1 jika sudah selesai.', 'all_active', 1, TRUE)
     ON CONFLICT (id) DO NOTHING`,
    [defaultReminderPagi, defaultReminderSore],
  );

  await activePool.query(`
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
    ON CONFLICT (phone, date, reminder_id) DO NOTHING
  `);
}

export async function getUser(phone: string): Promise<UserRow | null> {
  if (pool) {
    const result = await pool.query<UserRow>(
      'SELECT phone, name, role, is_active FROM users WHERE phone = $1 LIMIT 1',
      [phone],
    );
    return result.rows[0] ?? null;
  }
  return memoryUsers.get(phone) ?? null;
}

export async function upsertUser(phone: string, name: string, role: Role = 'user'): Promise<void> {
  if (pool) {
    await pool.query(
      `INSERT INTO users (phone, name, role, is_active)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (phone) DO UPDATE
       SET name = EXCLUDED.name, role = COALESCE(users.role, EXCLUDED.role)`,
      [phone, name, role],
    );
    return;
  }
  const existing = memoryUsers.get(phone);
  memoryUsers.set(phone, {
    phone,
    name,
    role: existing?.role ?? role,
    is_active: existing?.is_active ?? true,
    reminder_pagi: existing?.reminder_pagi ?? '07:25',
    reminder_sore: existing?.reminder_sore ?? '16:05',
    hari_kerja: existing?.hari_kerja ?? JSON.stringify([1, 2, 3, 4, 5]),
    max_followups: existing?.max_followups ?? 1,
  });
}

export async function updateUserSetting(
  phone: string,
  field: 'reminder_pagi' | 'reminder_sore' | 'hari_kerja' | 'max_followups' | 'is_active',
  value: string | number | boolean,
): Promise<void> {
  if (pool) {
    await pool.query(`UPDATE users SET ${field} = $2 WHERE phone = $1`, [phone, value]);
    return;
  }
  const current = memoryUsers.get(phone);
  if (!current) return;
  memoryUsers.set(phone, {
    ...current,
    [field]: value,
  });
}

export async function removeUser(phone: string): Promise<void> {
  if (pool) {
    await pool.query('DELETE FROM users WHERE phone = $1', [phone]);
    await pool.query('DELETE FROM flow_state WHERE phone = $1', [phone]);
    await pool.query('DELETE FROM pending_reminder_context WHERE phone = $1', [phone]);
    await pool.query('DELETE FROM attendance_log WHERE phone = $1', [phone]);
    await pool.query('DELETE FROM reminder_completion WHERE phone = $1', [phone]);
    await pool.query('DELETE FROM auto_resend_state WHERE phone = $1', [phone]);
    await pool.query('DELETE FROM leave_requests WHERE phone = $1', [phone]);
    return;
  }
  memoryUsers.delete(phone);
  memoryFlows.delete(phone);
  pendingReminderState.delete(phone);
  for (const key of attendanceState.keys()) {
    if (key.startsWith(`${phone}|`)) attendanceState.delete(key);
  }
  for (const key of autoResendState.keys()) {
    if (key.startsWith(`${phone}|`)) autoResendState.delete(key);
  }
  for (const [id, leave] of leaveState.entries()) {
    if (leave.phone === phone) leaveState.delete(id);
  }
}

export async function getAllUsers(): Promise<UserRow[]> {
  if (pool) {
    const result = await pool.query<UserRow>(
      `SELECT phone, name, role, is_active, reminder_pagi, reminder_sore, hari_kerja, max_followups
       FROM users`,
    );
    return result.rows;
  }
  return Array.from(memoryUsers.values());
}

function completionKey(phone: string, date: string, reminderId: string): string {
  return `${phone}|${date}|${reminderId}`;
}

function pendingKey(phone: string): string {
  return phone;
}

function autoResendKey(phone: string, date: string, reminderId: string): string {
  return `${phone}|${date}|${reminderId}`;
}

function toReminderId(value?: string): string {
  if (!value) return 'absen_pagi';
  if (value === 'pagi') return 'absen_pagi';
  if (value === 'sore') return 'absen_sore';
  return value;
}

export async function isAdmin(phone: string): Promise<boolean> {
  const user = await getUser(phone);
  return user?.role === 'admin';
}

export async function saveFlowState(
  phone: string,
  kind: FlowKind,
  data: Record<string, unknown>,
): Promise<void> {
  if (pool) {
    await pool.query(
      `INSERT INTO flow_state (phone, kind, data, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (phone)
       DO UPDATE SET kind = EXCLUDED.kind, data = EXCLUDED.data, updated_at = NOW()`,
      [phone, kind, JSON.stringify(data)],
    );
    return;
  }
  memoryFlows.set(phone, { phone, kind, data, updatedAt: new Date() });
}

export async function getFlowState(phone: string): Promise<FlowStateRecord | null> {
  if (pool) {
    const result = await pool.query<{ phone: string; kind: FlowKind; data: Record<string, unknown> }>(
      'SELECT phone, kind, data FROM flow_state WHERE phone = $1 LIMIT 1',
      [phone],
    );
    const row = result.rows[0];
    if (!row) return null;
    return { ...row, updatedAt: new Date() };
  }
  return memoryFlows.get(phone) ?? null;
}

export async function clearFlowState(phone: string): Promise<void> {
  if (pool) {
    await pool.query('DELETE FROM flow_state WHERE phone = $1', [phone]);
    return;
  }
  memoryFlows.delete(phone);
}

export async function checkRateLimit(
  phone: string,
  maxMessages: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; count: number; resetIn: number }> {
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const now = new Date();
      const windowStart = new Date(Date.now() - windowSeconds * 1000);
      const insert = await client.query<{ count: string; inserted: string }>(
        `WITH recent AS (
          SELECT COUNT(*)::int AS count
          FROM rate_limit
          WHERE phone = $1 AND timestamp >= $2
        ), inserted AS (
          INSERT INTO rate_limit (phone, timestamp)
          SELECT $1, $3
          WHERE (SELECT count FROM recent) < $4
          RETURNING 1
        )
        SELECT
          (SELECT count FROM recent)::text AS count,
          (SELECT COUNT(*)::int FROM inserted)::text AS inserted`,
        [phone, windowStart.toISOString(), now.toISOString(), maxMessages],
      );
      await client.query('COMMIT');
      const count = Number.parseInt(insert.rows[0]?.count ?? '0', 10);
      const inserted = Number.parseInt(insert.rows[0]?.inserted ?? '0', 10) > 0;
      return {
        allowed: inserted,
        count: inserted ? count + 1 : count,
        resetIn: windowSeconds,
      };
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  const nowMs = Date.now();
  const current = rateLimitState.get(phone);
  if (!current || nowMs >= current.resetAtMs) {
    rateLimitState.set(phone, { count: 1, resetAtMs: nowMs + windowSeconds * 1000 });
    return { allowed: true, count: 1, resetIn: windowSeconds };
  }

  const nextCount = current.count + 1;
  rateLimitState.set(phone, { ...current, count: nextCount });
  const resetIn = Math.max(1, Math.ceil((current.resetAtMs - nowMs) / 1000));
  return {
    allowed: nextCount <= maxMessages,
    count: nextCount,
    resetIn,
  };
}

export async function setPendingReminderContext(
  phone: string,
  reminderId: string,
  date: string,
): Promise<void> {
  if (pool) {
    await pool.query(
      `INSERT INTO pending_reminder_context (phone, date, reminder_id, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (phone)
       DO UPDATE SET date = EXCLUDED.date, reminder_id = EXCLUDED.reminder_id, updated_at = NOW()`,
      [phone, date, reminderId],
    );
    return;
  }
  pendingReminderState.set(pendingKey(phone), { reminder_id: reminderId, date });
}

export async function getPendingReminderContext(
  phone: string,
  date: string,
): Promise<ReminderType | null> {
  if (pool) {
    const result = await pool.query<{ reminder_id: string }>(
      'SELECT reminder_id FROM pending_reminder_context WHERE phone = $1 AND date = $2 LIMIT 1',
      [phone, date],
    );
    return result.rows[0]?.reminder_id ?? null;
  }
  const row = pendingReminderState.get(pendingKey(phone));
  if (!row || row.date !== date) return null;
  return row.reminder_id;
}

export async function clearPendingReminderContext(phone: string, date?: string): Promise<void> {
  if (pool) {
    if (date) {
      await pool.query('DELETE FROM pending_reminder_context WHERE phone = $1 AND date = $2', [phone, date]);
    } else {
      await pool.query('DELETE FROM pending_reminder_context WHERE phone = $1', [phone]);
    }
    return;
  }
  if (!date) {
    pendingReminderState.delete(pendingKey(phone));
    return;
  }
  const row = pendingReminderState.get(pendingKey(phone));
  if (row?.date === date) pendingReminderState.delete(pendingKey(phone));
}

export async function clearAllPendingReminderContexts(): Promise<void> {
  if (pool) {
    await pool.query('DELETE FROM pending_reminder_context');
    return;
  }
  pendingReminderState.clear();
}

export async function clearDailyRuntimeState(currentDate: string): Promise<void> {
  if (pool) {
    await pool.query('DELETE FROM flow_state');
    await pool.query('DELETE FROM pending_reminder_context WHERE date < $1', [currentDate]);
    await pool.query('DELETE FROM auto_resend_state WHERE date < $1', [currentDate]);
    return;
  }
  memoryFlows.clear();
  for (const [phone, row] of pendingReminderState.entries()) {
    if (row.date < currentDate) pendingReminderState.delete(phone);
  }
  for (const [key, row] of autoResendState.entries()) {
    if (row.date < currentDate) autoResendState.delete(key);
  }
}

export async function isHoliday(date: string): Promise<boolean> {
  if (pool) {
    const result = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM holidays WHERE date = $1',
      [date],
    );
    return Number.parseInt(result.rows[0]?.count ?? '0', 10) > 0;
  }
  return holidayState.has(date);
}

export async function getHoliday(date: string): Promise<{ date: string; name: string; is_national: boolean } | null> {
  if (pool) {
    const result = await pool.query<{ date: string; name: string; is_national: boolean }>(
      'SELECT date, name, is_national FROM holidays WHERE date = $1 LIMIT 1',
      [date],
    );
    return result.rows[0] ?? null;
  }
  return holidayState.get(date) ?? null;
}

export async function addHoliday(date: string, name: string, isNational = false): Promise<void> {
  if (pool) {
    await pool.query(
      `INSERT INTO holidays (date, name, is_national)
       VALUES ($1, $2, $3)
       ON CONFLICT (date) DO UPDATE SET name = EXCLUDED.name, is_national = EXCLUDED.is_national`,
      [date, name, isNational],
    );
    return;
  }
  holidayState.set(date, { date, name, is_national: isNational });
}

export async function replaceNationalHolidays(
  rows: Array<{ date: string; name: string }>,
): Promise<void> {
  if (pool) {
    await pool.query('DELETE FROM holidays WHERE is_national = TRUE');
    for (const row of rows) {
      await pool.query(
        `INSERT INTO holidays (date, name, is_national)
         VALUES ($1, $2, TRUE)
         ON CONFLICT (date) DO UPDATE SET name = EXCLUDED.name, is_national = TRUE`,
        [row.date, row.name],
      );
    }
    return;
  }
  for (const [date, row] of holidayState.entries()) {
    if (row.is_national) holidayState.delete(date);
  }
  for (const row of rows) {
    holidayState.set(row.date, { date: row.date, name: row.name, is_national: true });
  }
}

export async function getActiveLeaves(phone: string, date: string): Promise<LeaveRecord[]> {
  if (pool) {
    const result = await pool.query<LeaveRecord>(
      `SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE phone = $1
         AND status = 'approved'
         AND start_date <= $2
         AND end_date >= $2`,
      [phone, date],
    );
    return result.rows;
  }
  return Array.from(leaveState.values()).filter(
    (leave) => leave.phone === phone
      && leave.status === 'approved'
      && leave.start_date <= date
      && leave.end_date >= date,
  );
}

export async function addLeaveRequest(
  phone: string,
  startDate: string,
  endDate: string,
  reason: string,
  status: LeaveStatus,
): Promise<number> {
  if (pool) {
    const result = await pool.query<{ id: number }>(
      `INSERT INTO leave_requests (phone, start_date, end_date, reason, status)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`,
      [phone, startDate, endDate, reason, status],
    );
    return result.rows[0].id;
  }
  leaveCounter += 1;
  leaveState.set(leaveCounter, {
    id: leaveCounter,
    phone,
    start_date: startDate,
    end_date: endDate,
    reason,
    status,
  });
  return leaveCounter;
}

export async function findOverlappingLeave(
  phone: string,
  startDate: string,
  endDate: string,
): Promise<LeaveRecord | null> {
  if (pool) {
    const result = await pool.query<LeaveRecord>(
      `SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE phone = $1
         AND status IN ('approved', 'pending')
         AND start_date <= $3
         AND end_date >= $2
       LIMIT 1`,
      [phone, startDate, endDate],
    );
    return result.rows[0] ?? null;
  }
  return Array.from(leaveState.values()).find(
    (leave) => leave.phone === phone
      && (leave.status === 'approved' || leave.status === 'pending')
      && leave.start_date <= endDate
      && leave.end_date >= startDate,
  ) ?? null;
}

export async function getLeaveById(id: number): Promise<LeaveRecord | null> {
  if (pool) {
    const result = await pool.query<LeaveRecord>(
      `SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE id = $1
       LIMIT 1`,
      [id],
    );
    return result.rows[0] ?? null;
  }
  return leaveState.get(id) ?? null;
}

export async function setLeaveStatus(id: number, status: LeaveStatus): Promise<void> {
  if (pool) {
    await pool.query('UPDATE leave_requests SET status = $2 WHERE id = $1', [id, status]);
    return;
  }
  const row = leaveState.get(id);
  if (!row) return;
  leaveState.set(id, { ...row, status });
}

export async function getAllLeaves(phone: string): Promise<LeaveRecord[]> {
  if (pool) {
    const result = await pool.query<LeaveRecord>(
      `SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE phone = $1
       ORDER BY id DESC`,
      [phone],
    );
    return result.rows;
  }
  return Array.from(leaveState.values())
    .filter((leave) => leave.phone === phone)
    .sort((a, b) => b.id - a.id);
}

export async function cancelLeave(id: number, phone: string): Promise<void> {
  if (pool) {
    await pool.query('UPDATE leave_requests SET status = $3 WHERE id = $1 AND phone = $2', [id, phone, 'cancelled']);
    return;
  }
  const row = leaveState.get(id);
  if (!row || row.phone !== phone) return;
  leaveState.set(id, { ...row, status: 'cancelled' });
}

export async function getDefaultReminderPagi(): Promise<string> {
  if (pool) {
    const result = await pool.query<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'default_reminder_pagi' LIMIT 1",
    );
    return result.rows[0]?.value ?? defaultReminderPagi;
  }
  return defaultReminderPagi;
}

export async function getDefaultReminderSore(): Promise<string> {
  if (pool) {
    const result = await pool.query<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'default_reminder_sore' LIMIT 1",
    );
    return result.rows[0]?.value ?? defaultReminderSore;
  }
  return defaultReminderSore;
}

export async function setDefaultReminderTime(
  type: ReminderType,
  timeValue: string,
): Promise<DefaultReminderResult> {
  if (pool) {
    const key = type === 'pagi' ? 'default_reminder_pagi' : 'default_reminder_sore';
    const oldDefault = type === 'pagi'
      ? await getDefaultReminderPagi()
      : await getDefaultReminderSore();
    await pool.query(
      `INSERT INTO settings (key, value)
       VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [key, timeValue],
    );
    const field = type === 'pagi' ? 'reminder_pagi' : 'reminder_sore';
    const flag = type === 'pagi' ? 'uses_default_pagi' : 'uses_default_sore';
    const update = await pool.query(
      `UPDATE users
       SET ${field} = $1
       WHERE ${flag} = TRUE`,
      [timeValue],
    );
    return {
      oldDefault,
      newDefault: timeValue,
      updatedCount: update.rowCount ?? 0,
    };
  }

  const oldDefault = type === 'pagi' ? defaultReminderPagi : defaultReminderSore;
  if (type === 'pagi') defaultReminderPagi = timeValue;
  else defaultReminderSore = timeValue;
  ensureMemoryReminderDefaults();
  const reminderId = type === 'pagi' ? 'absen_pagi' : 'absen_sore';
  const currentReminder = memoryReminderDefinitions.get(reminderId);
  if (currentReminder) {
    memoryReminderDefinitions.set(reminderId, { ...currentReminder, time: timeValue });
  }
  let updatedCount = 0;
  for (const [phone, user] of memoryUsers.entries()) {
    if (type === 'pagi') {
      if ((user.reminder_pagi ?? oldDefault) === oldDefault) {
        updatedCount += 1;
        memoryUsers.set(phone, { ...user, reminder_pagi: timeValue });
      }
    } else if ((user.reminder_sore ?? oldDefault) === oldDefault) {
      updatedCount += 1;
      memoryUsers.set(phone, { ...user, reminder_sore: timeValue });
    }
  }
  return {
    oldDefault,
    newDefault: timeValue,
    updatedCount,
  };
}

export async function listReminderDefinitions(includeInactive = false): Promise<ReminderDefinition[]> {
  if (pool) {
    const result = await pool.query<ReminderDefinition>(
      `SELECT id, title, time, days::text, message_template, target, max_followups, is_active
       FROM reminder_definitions
       ${includeInactive ? '' : 'WHERE is_active = TRUE'}
       ORDER BY time ASC, id ASC`,
    );
    return result.rows;
  }
  ensureMemoryReminderDefaults();
  const rows = Array.from(memoryReminderDefinitions.values()).sort((a, b) => {
    if (a.time === b.time) return a.id.localeCompare(b.id);
    return a.time.localeCompare(b.time);
  });
  return includeInactive ? rows : rows.filter((row) => row.is_active);
}

export async function upsertReminderDefinition(
  reminder: ReminderDefinition,
): Promise<void> {
  if (pool) {
    await pool.query(
      `INSERT INTO reminder_definitions (id, title, time, days, message_template, target, max_followups, is_active, updated_at)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, NOW())
       ON CONFLICT (id) DO UPDATE
       SET title = EXCLUDED.title,
           time = EXCLUDED.time,
           days = EXCLUDED.days,
           message_template = EXCLUDED.message_template,
           target = EXCLUDED.target,
           max_followups = EXCLUDED.max_followups,
           is_active = EXCLUDED.is_active,
           updated_at = NOW()`,
      [
        reminder.id,
        reminder.title,
        reminder.time,
        reminder.days,
        reminder.message_template,
        reminder.target,
        reminder.max_followups,
        reminder.is_active,
      ],
    );
    return;
  }
  ensureMemoryReminderDefaults();
  memoryReminderDefinitions.set(reminder.id, reminder);
}

export async function setReminderDefinitionActive(id: string, isActive: boolean): Promise<boolean> {
  if (pool) {
    const result = await pool.query(
      `UPDATE reminder_definitions SET is_active = $2, updated_at = NOW() WHERE id = $1`,
      [id, isActive],
    );
    return (result.rowCount ?? 0) > 0;
  }
  ensureMemoryReminderDefaults();
  const current = memoryReminderDefinitions.get(id);
  if (!current) return false;
  memoryReminderDefinitions.set(id, { ...current, is_active: isActive });
  return true;
}

export async function getReminderCompletion(
  phone: string,
  reminderId: string,
  date: string,
): Promise<ReminderCompletionRecord | null> {
  if (pool) {
    const result = await pool.query<ReminderCompletionRecord>(
      `SELECT phone, date, reminder_id, confirmed_at, method
       FROM reminder_completion
       WHERE phone = $1 AND date = $2 AND reminder_id = $3
       LIMIT 1`,
      [phone, date, reminderId],
    );
    if (result.rows[0]) return result.rows[0];

    const legacyType = reminderId === 'absen_pagi' ? 'pagi' : reminderId === 'absen_sore' ? 'sore' : reminderId;
    const legacy = await pool.query<AttendanceLogRecord>(
      `SELECT phone, date, type, confirmed_at, method
       FROM attendance_log
       WHERE phone = $1 AND date = $2 AND type = $3
       LIMIT 1`,
      [phone, date, legacyType],
    );
    if (!legacy.rows[0]) return null;
    return {
      phone: legacy.rows[0].phone,
      date: legacy.rows[0].date,
      reminder_id: reminderId,
      confirmed_at: legacy.rows[0].confirmed_at,
      method: legacy.rows[0].method,
    };
  }
  return attendanceState.get(completionKey(phone, date, reminderId)) ?? null;
}

export async function getReminderHistory(
  phone: string,
  limit = 14,
): Promise<ReminderCompletionRecord[]> {
  if (pool) {
    const result = await pool.query<ReminderCompletionRecord>(
      `SELECT phone, date, reminder_id, confirmed_at, method
       FROM reminder_completion
       WHERE phone = $1
       ORDER BY date DESC, confirmed_at DESC
       LIMIT $2`,
      [phone, limit],
    );
    return result.rows;
  }
  return Array.from(attendanceState.values())
    .filter((row) => row.phone === phone)
    .sort((a, b) => {
      if (a.date === b.date) return b.confirmed_at.localeCompare(a.confirmed_at);
      return b.date.localeCompare(a.date);
    })
    .slice(0, limit);
}

export async function confirmReminderCompletion(
  phone: string,
  reminderId: string,
  method: AttendanceMethod,
  date: string,
  confirmedAt: string,
): Promise<ReminderCompletionRecord> {
  if (pool) {
    const result = await pool.query<ReminderCompletionRecord>(
      `INSERT INTO reminder_completion (phone, date, reminder_id, confirmed_at, method)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (phone, date, reminder_id)
       DO UPDATE SET confirmed_at = EXCLUDED.confirmed_at, method = EXCLUDED.method
       RETURNING phone, date, reminder_id, confirmed_at, method`,
      [phone, date, reminderId, confirmedAt, method],
    );
    return result.rows[0];
  }
  const record: ReminderCompletionRecord = { phone, date, reminder_id: reminderId, confirmed_at: confirmedAt, method };
  attendanceState.set(completionKey(phone, date, reminderId), record);
  return record;
}

export async function getAttendanceToday(
  phone: string,
  type: ReminderType,
  date: string,
): Promise<AttendanceLogRecord | null> {
  const reminderId = type === 'pagi' ? 'absen_pagi' : type === 'sore' ? 'absen_sore' : type;
  const completion = await getReminderCompletion(phone, reminderId, date);
  if (!completion) return null;
  return {
    phone: completion.phone,
    date: completion.date,
    type,
    confirmed_at: completion.confirmed_at,
    method: completion.method,
  };
}

export async function getAttendanceHistory(
  phone: string,
  limit = 14,
): Promise<AttendanceLogRecord[]> {
  const rows = await getReminderHistory(phone, limit);
  return rows.map((row) => ({
    phone: row.phone,
    date: row.date,
    type: row.reminder_id === 'absen_pagi' ? 'pagi' : row.reminder_id === 'absen_sore' ? 'sore' : row.reminder_id,
    confirmed_at: row.confirmed_at,
    method: row.method,
  }));
}

export async function confirmAttendance(
  phone: string,
  type: ReminderType,
  method: AttendanceMethod,
  date: string,
  confirmedAt: string,
): Promise<AttendanceLogRecord> {
  const reminderId = type === 'pagi' ? 'absen_pagi' : type === 'sore' ? 'absen_sore' : type;
  const completion = await confirmReminderCompletion(phone, reminderId, method, date, confirmedAt);
  return {
    phone: completion.phone,
    date: completion.date,
    type,
    confirmed_at: completion.confirmed_at,
    method: completion.method,
  };
}

export async function upsertAutoResendState(record: AutoResendRecord): Promise<void> {
  const reminderId = toReminderId(record.reminder_id ?? record.type);
  const reminderTitle = record.reminder_title ?? reminderId;
  if (pool) {
    await pool.query(
      `INSERT INTO auto_resend_state (phone, date, reminder_id, followup_count, max_followups, next_run_at, name, reminder_title)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (phone, date, reminder_id)
       DO UPDATE SET followup_count = EXCLUDED.followup_count,
                     max_followups = EXCLUDED.max_followups,
                     next_run_at = EXCLUDED.next_run_at,
                     name = EXCLUDED.name,
                     reminder_title = EXCLUDED.reminder_title`,
      [
        record.phone,
        record.date,
        reminderId,
        record.followup_count,
        record.max_followups,
        record.next_run_at,
        record.name,
        reminderTitle,
      ],
    );
    return;
  }
  autoResendState.set(autoResendKey(record.phone, record.date, reminderId), {
    ...record,
    reminder_id: reminderId,
    reminder_title: reminderTitle,
  });
}

export async function getDueAutoResendStates(nowIso: string): Promise<AutoResendRecord[]> {
  if (pool) {
    const result = await pool.query<AutoResendRecord>(
      `SELECT phone,
              date,
              COALESCE(reminder_id, 'absen_pagi') AS reminder_id,
              followup_count,
              max_followups,
              next_run_at,
              name,
              COALESCE(reminder_title, reminder_id, '') AS reminder_title
       FROM auto_resend_state
       WHERE next_run_at <= $1`,
      [nowIso],
    );
    return result.rows;
  }
  return Array.from(autoResendState.values()).filter((row) => row.next_run_at <= nowIso);
}

export async function tryClaimAutoResendState(
  phone: string,
  date: string,
  reminderId: string,
  expectedCount: number,
  nextRunAt: string,
): Promise<boolean> {
  const resolvedReminderId = toReminderId(reminderId);
  if (pool) {
    const result = await pool.query<{ phone: string }>(
      `UPDATE auto_resend_state
       SET next_run_at = $5, updated_at = NOW()
       WHERE phone = $1
         AND date = $2
         AND reminder_id = $3
         AND followup_count = $4
       RETURNING phone`,
      [phone, date, resolvedReminderId, expectedCount, nextRunAt],
    );
    return (result.rowCount ?? 0) > 0;
  }
  const key = autoResendKey(phone, date, resolvedReminderId);
  const row = autoResendState.get(key);
  if (!row || row.followup_count !== expectedCount) return false;
  autoResendState.set(key, { ...row, next_run_at: nextRunAt });
  return true;
}

export async function markMessageDispatched(idempotencyKey: string): Promise<boolean> {
  if (pool) {
    const result = await pool.query(
      `INSERT INTO sent_message_log (idempotency_key)
       VALUES ($1)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [idempotencyKey],
    );
    return (result.rowCount ?? 0) > 0;
  }
  if (sentMessageState.has(idempotencyKey)) return false;
  sentMessageState.add(idempotencyKey);
  return true;
}

export async function removeAutoResendState(
  phone: string,
  date: string,
  reminderId: string,
): Promise<void> {
  const resolvedReminderId = toReminderId(reminderId);
  if (pool) {
    await pool.query('DELETE FROM auto_resend_state WHERE phone = $1 AND date = $2 AND reminder_id = $3', [
      phone,
      date,
      resolvedReminderId,
    ]);
    return;
  }
  autoResendState.delete(autoResendKey(phone, date, resolvedReminderId));
}

export async function getAllActiveUsers(): Promise<ActiveUser[]> {
  if (pool) {
    const query = 'SELECT phone FROM users WHERE is_active = TRUE';
    const result = await pool.query<{ phone: string }>(query);
    return result.rows;
  }
  return Array.from(memoryUsers.values())
    .filter((user) => user.is_active)
    .map((user) => ({ phone: user.phone }));
}

export async function getAllAdmins(): Promise<ActiveUser[]> {
  if (pool) {
    const result = await pool.query<{ phone: string }>(
      "SELECT phone FROM users WHERE role = 'admin'",
    );
    return result.rows;
  }
  return Array.from(memoryUsers.values())
    .filter((user) => user.role === 'admin')
    .map((user) => ({ phone: user.phone }));
}

export async function getUpcomingHolidays(limit = 10): Promise<Array<{ date: string; name: string; is_national: boolean }>> {
  if (pool) {
    const result = await pool.query<{ date: string; name: string; is_national: boolean }>(
      `SELECT date, name, is_national
       FROM holidays
       WHERE date >= $1
       ORDER BY date ASC
       LIMIT $2`,
      [new Date().toISOString().slice(0, 10), limit],
    );
    return result.rows;
  }
  return Array.from(holidayState.values())
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, limit);
}

export async function getUserStatsForDate(date: string): Promise<UserStats> {
  if (pool) {
    const users = await pool.query<{ total: string; active: string }>(
      `SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE is_active = TRUE)::text AS active
       FROM users`,
    );
    const leave = await pool.query<{ count: string }>(
      `SELECT COUNT(DISTINCT phone)::text AS count
       FROM leave_requests
       WHERE status = 'approved'
         AND start_date <= $1
         AND end_date >= $1`,
      [date],
    );
    const summary = await pool.query<{ reminder_id: string; title: string; count: string }>(
      `SELECT rc.reminder_id, COALESCE(rd.title, rc.reminder_id) AS title, COUNT(*)::text AS count
       FROM reminder_completion rc
       LEFT JOIN reminder_definitions rd ON rd.id = rc.reminder_id
       WHERE rc.date = $1
       GROUP BY rc.reminder_id, COALESCE(rd.title, rc.reminder_id)
       ORDER BY count DESC`,
      [date],
    );
    return {
      totalUsers: Number.parseInt(users.rows[0]?.total ?? '0', 10),
      activeUsers: Number.parseInt(users.rows[0]?.active ?? '0', 10),
      onLeaveToday: Number.parseInt(leave.rows[0]?.count ?? '0', 10),
      completionSummary: summary.rows.map((row) => ({
        reminderId: row.reminder_id,
        title: row.title,
        count: Number.parseInt(row.count, 10),
      })),
    };
  }

  const users = Array.from(memoryUsers.values());
  const onLeave = new Set(
    Array.from(leaveState.values())
      .filter((leave) => leave.status === 'approved' && leave.start_date <= date && leave.end_date >= date)
      .map((leave) => leave.phone),
  );
  const completionRows = Array.from(attendanceState.values()).filter((row) => row.date === date);
  const summaryMap = new Map<string, number>();
  for (const row of completionRows) {
    summaryMap.set(row.reminder_id, (summaryMap.get(row.reminder_id) ?? 0) + 1);
  }
  return {
    totalUsers: users.length,
    activeUsers: users.filter((u) => u.is_active).length,
    onLeaveToday: onLeave.size,
    completionSummary: Array.from(summaryMap.entries()).map(([reminderId, count]) => ({
      reminderId,
      title: reminderId,
      count,
    })),
  };
}

