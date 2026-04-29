"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.connect = connect;
exports.close = close;
exports.getUser = getUser;
exports.upsertUser = upsertUser;
exports.updateUserSetting = updateUserSetting;
exports.removeUser = removeUser;
exports.getAllUsers = getAllUsers;
exports.isAdmin = isAdmin;
exports.saveFlowState = saveFlowState;
exports.getFlowState = getFlowState;
exports.clearFlowState = clearFlowState;
exports.checkRateLimit = checkRateLimit;
exports.setPendingReminderContext = setPendingReminderContext;
exports.getPendingReminderContext = getPendingReminderContext;
exports.clearPendingReminderContext = clearPendingReminderContext;
exports.clearAllPendingReminderContexts = clearAllPendingReminderContexts;
exports.clearDailyRuntimeState = clearDailyRuntimeState;
exports.isHoliday = isHoliday;
exports.getHoliday = getHoliday;
exports.addHoliday = addHoliday;
exports.replaceNationalHolidays = replaceNationalHolidays;
exports.getActiveLeaves = getActiveLeaves;
exports.addLeaveRequest = addLeaveRequest;
exports.findOverlappingLeave = findOverlappingLeave;
exports.getLeaveById = getLeaveById;
exports.setLeaveStatus = setLeaveStatus;
exports.getAllLeaves = getAllLeaves;
exports.cancelLeave = cancelLeave;
exports.getDefaultReminderPagi = getDefaultReminderPagi;
exports.getDefaultReminderSore = getDefaultReminderSore;
exports.setDefaultReminderTime = setDefaultReminderTime;
exports.getAttendanceToday = getAttendanceToday;
exports.getAttendanceHistory = getAttendanceHistory;
exports.confirmAttendance = confirmAttendance;
exports.upsertAutoResendState = upsertAutoResendState;
exports.getDueAutoResendStates = getDueAutoResendStates;
exports.tryClaimAutoResendState = tryClaimAutoResendState;
exports.markMessageDispatched = markMessageDispatched;
exports.removeAutoResendState = removeAutoResendState;
exports.getAllActiveUsers = getAllActiveUsers;
exports.getAllAdmins = getAllAdmins;
exports.getUpcomingHolidays = getUpcomingHolidays;
exports.getUserStatsForDate = getUserStatsForDate;
const pg_1 = require("pg");
const env_1 = require("../config/env");
let pool = null;
const memoryUsers = new Map();
const memoryFlows = new Map();
const rateLimitState = new Map();
const pendingReminderState = new Map();
const attendanceState = new Map();
const autoResendState = new Map();
const holidayState = new Map();
const leaveState = new Map();
const sentMessageState = new Set();
let leaveCounter = 0;
async function connect() {
    if (!env_1.env.DATABASE_URL) {
        return;
    }
    pool = new pg_1.Pool({ connectionString: env_1.env.DATABASE_URL });
    await pool.query('SELECT 1');
    await ensureSchema(pool);
}
async function close() {
    if (!pool)
        return;
    await pool.end();
    pool = null;
}
let defaultReminderPagi = '07:25';
let defaultReminderSore = '16:05';
async function ensureSchema(activePool) {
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
      type TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
    await activePool.query(`
    CREATE TABLE IF NOT EXISTS auto_resend_state (
      phone TEXT NOT NULL REFERENCES users(phone) ON DELETE CASCADE,
      date TEXT NOT NULL,
      type TEXT NOT NULL,
      followup_count INTEGER NOT NULL DEFAULT 0,
      max_followups INTEGER NOT NULL DEFAULT 1,
      next_run_at TEXT NOT NULL,
      name TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (phone, date, type)
    )
  `);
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
    await activePool.query(`INSERT INTO settings (key, value)
     VALUES ('default_reminder_pagi', $1)
     ON CONFLICT (key) DO NOTHING`, [defaultReminderPagi]);
    await activePool.query(`INSERT INTO settings (key, value)
     VALUES ('default_reminder_sore', $1)
     ON CONFLICT (key) DO NOTHING`, [defaultReminderSore]);
}
async function getUser(phone) {
    if (pool) {
        const result = await pool.query('SELECT phone, name, role, is_active FROM users WHERE phone = $1 LIMIT 1', [phone]);
        return result.rows[0] ?? null;
    }
    return memoryUsers.get(phone) ?? null;
}
async function upsertUser(phone, name, role = 'user') {
    if (pool) {
        await pool.query(`INSERT INTO users (phone, name, role, is_active)
       VALUES ($1, $2, $3, TRUE)
       ON CONFLICT (phone) DO UPDATE
       SET name = EXCLUDED.name, role = COALESCE(users.role, EXCLUDED.role)`, [phone, name, role]);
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
async function updateUserSetting(phone, field, value) {
    if (pool) {
        await pool.query(`UPDATE users SET ${field} = $2 WHERE phone = $1`, [phone, value]);
        return;
    }
    const current = memoryUsers.get(phone);
    if (!current)
        return;
    memoryUsers.set(phone, {
        ...current,
        [field]: value,
    });
}
async function removeUser(phone) {
    if (pool) {
        await pool.query('DELETE FROM users WHERE phone = $1', [phone]);
        await pool.query('DELETE FROM flow_state WHERE phone = $1', [phone]);
        await pool.query('DELETE FROM pending_reminder_context WHERE phone = $1', [phone]);
        await pool.query('DELETE FROM attendance_log WHERE phone = $1', [phone]);
        await pool.query('DELETE FROM auto_resend_state WHERE phone = $1', [phone]);
        await pool.query('DELETE FROM leave_requests WHERE phone = $1', [phone]);
        return;
    }
    memoryUsers.delete(phone);
    memoryFlows.delete(phone);
    pendingReminderState.delete(phone);
    for (const key of attendanceState.keys()) {
        if (key.startsWith(`${phone}|`))
            attendanceState.delete(key);
    }
    for (const key of autoResendState.keys()) {
        if (key.startsWith(`${phone}|`))
            autoResendState.delete(key);
    }
    for (const [id, leave] of leaveState.entries()) {
        if (leave.phone === phone)
            leaveState.delete(id);
    }
}
async function getAllUsers() {
    if (pool) {
        const result = await pool.query(`SELECT phone, name, role, is_active, reminder_pagi, reminder_sore, hari_kerja, max_followups
       FROM users`);
        return result.rows;
    }
    return Array.from(memoryUsers.values());
}
function attendanceKey(phone, date, type) {
    return `${phone}|${date}|${type}`;
}
function pendingKey(phone) {
    return phone;
}
function autoResendKey(phone, date, type) {
    return `${phone}|${date}|${type}`;
}
async function isAdmin(phone) {
    const user = await getUser(phone);
    return user?.role === 'admin';
}
async function saveFlowState(phone, kind, data) {
    if (pool) {
        await pool.query(`INSERT INTO flow_state (phone, kind, data, updated_at)
       VALUES ($1, $2, $3::jsonb, NOW())
       ON CONFLICT (phone)
       DO UPDATE SET kind = EXCLUDED.kind, data = EXCLUDED.data, updated_at = NOW()`, [phone, kind, JSON.stringify(data)]);
        return;
    }
    memoryFlows.set(phone, { phone, kind, data, updatedAt: new Date() });
}
async function getFlowState(phone) {
    if (pool) {
        const result = await pool.query('SELECT phone, kind, data FROM flow_state WHERE phone = $1 LIMIT 1', [phone]);
        const row = result.rows[0];
        if (!row)
            return null;
        return { ...row, updatedAt: new Date() };
    }
    return memoryFlows.get(phone) ?? null;
}
async function clearFlowState(phone) {
    if (pool) {
        await pool.query('DELETE FROM flow_state WHERE phone = $1', [phone]);
        return;
    }
    memoryFlows.delete(phone);
}
async function checkRateLimit(phone, maxMessages, windowSeconds) {
    if (pool) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const now = new Date();
            const windowStart = new Date(Date.now() - windowSeconds * 1000);
            const insert = await client.query(`WITH recent AS (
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
          (SELECT COUNT(*)::int FROM inserted)::text AS inserted`, [phone, windowStart.toISOString(), now.toISOString(), maxMessages]);
            await client.query('COMMIT');
            const count = Number.parseInt(insert.rows[0]?.count ?? '0', 10);
            const inserted = Number.parseInt(insert.rows[0]?.inserted ?? '0', 10) > 0;
            return {
                allowed: inserted,
                count: inserted ? count + 1 : count,
                resetIn: windowSeconds,
            };
        }
        catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        finally {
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
async function setPendingReminderContext(phone, type, date) {
    if (pool) {
        await pool.query(`INSERT INTO pending_reminder_context (phone, date, type, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (phone)
       DO UPDATE SET date = EXCLUDED.date, type = EXCLUDED.type, updated_at = NOW()`, [phone, date, type]);
        return;
    }
    pendingReminderState.set(pendingKey(phone), { type, date });
}
async function getPendingReminderContext(phone, date) {
    if (pool) {
        const result = await pool.query('SELECT type FROM pending_reminder_context WHERE phone = $1 AND date = $2 LIMIT 1', [phone, date]);
        return result.rows[0]?.type ?? null;
    }
    const row = pendingReminderState.get(pendingKey(phone));
    if (!row || row.date !== date)
        return null;
    return row.type;
}
async function clearPendingReminderContext(phone, date) {
    if (pool) {
        if (date) {
            await pool.query('DELETE FROM pending_reminder_context WHERE phone = $1 AND date = $2', [phone, date]);
        }
        else {
            await pool.query('DELETE FROM pending_reminder_context WHERE phone = $1', [phone]);
        }
        return;
    }
    if (!date) {
        pendingReminderState.delete(pendingKey(phone));
        return;
    }
    const row = pendingReminderState.get(pendingKey(phone));
    if (row?.date === date)
        pendingReminderState.delete(pendingKey(phone));
}
async function clearAllPendingReminderContexts() {
    if (pool) {
        await pool.query('DELETE FROM pending_reminder_context');
        return;
    }
    pendingReminderState.clear();
}
async function clearDailyRuntimeState(currentDate) {
    if (pool) {
        await pool.query('DELETE FROM flow_state');
        await pool.query('DELETE FROM pending_reminder_context WHERE date < $1', [currentDate]);
        await pool.query('DELETE FROM auto_resend_state WHERE date < $1', [currentDate]);
        return;
    }
    memoryFlows.clear();
    for (const [phone, row] of pendingReminderState.entries()) {
        if (row.date < currentDate)
            pendingReminderState.delete(phone);
    }
    for (const [key, row] of autoResendState.entries()) {
        if (row.date < currentDate)
            autoResendState.delete(key);
    }
}
async function isHoliday(date) {
    if (pool) {
        const result = await pool.query('SELECT COUNT(*)::text AS count FROM holidays WHERE date = $1', [date]);
        return Number.parseInt(result.rows[0]?.count ?? '0', 10) > 0;
    }
    return holidayState.has(date);
}
async function getHoliday(date) {
    if (pool) {
        const result = await pool.query('SELECT date, name, is_national FROM holidays WHERE date = $1 LIMIT 1', [date]);
        return result.rows[0] ?? null;
    }
    return holidayState.get(date) ?? null;
}
async function addHoliday(date, name, isNational = false) {
    if (pool) {
        await pool.query(`INSERT INTO holidays (date, name, is_national)
       VALUES ($1, $2, $3)
       ON CONFLICT (date) DO UPDATE SET name = EXCLUDED.name, is_national = EXCLUDED.is_national`, [date, name, isNational]);
        return;
    }
    holidayState.set(date, { date, name, is_national: isNational });
}
async function replaceNationalHolidays(rows) {
    if (pool) {
        await pool.query('DELETE FROM holidays WHERE is_national = TRUE');
        for (const row of rows) {
            await pool.query(`INSERT INTO holidays (date, name, is_national)
         VALUES ($1, $2, TRUE)
         ON CONFLICT (date) DO UPDATE SET name = EXCLUDED.name, is_national = TRUE`, [row.date, row.name]);
        }
        return;
    }
    for (const [date, row] of holidayState.entries()) {
        if (row.is_national)
            holidayState.delete(date);
    }
    for (const row of rows) {
        holidayState.set(row.date, { date: row.date, name: row.name, is_national: true });
    }
}
async function getActiveLeaves(phone, date) {
    if (pool) {
        const result = await pool.query(`SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE phone = $1
         AND status = 'approved'
         AND start_date <= $2
         AND end_date >= $2`, [phone, date]);
        return result.rows;
    }
    return Array.from(leaveState.values()).filter((leave) => leave.phone === phone
        && leave.status === 'approved'
        && leave.start_date <= date
        && leave.end_date >= date);
}
async function addLeaveRequest(phone, startDate, endDate, reason, status) {
    if (pool) {
        const result = await pool.query(`INSERT INTO leave_requests (phone, start_date, end_date, reason, status)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id`, [phone, startDate, endDate, reason, status]);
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
async function findOverlappingLeave(phone, startDate, endDate) {
    if (pool) {
        const result = await pool.query(`SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE phone = $1
         AND status IN ('approved', 'pending')
         AND start_date <= $3
         AND end_date >= $2
       LIMIT 1`, [phone, startDate, endDate]);
        return result.rows[0] ?? null;
    }
    return Array.from(leaveState.values()).find((leave) => leave.phone === phone
        && (leave.status === 'approved' || leave.status === 'pending')
        && leave.start_date <= endDate
        && leave.end_date >= startDate) ?? null;
}
async function getLeaveById(id) {
    if (pool) {
        const result = await pool.query(`SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE id = $1
       LIMIT 1`, [id]);
        return result.rows[0] ?? null;
    }
    return leaveState.get(id) ?? null;
}
async function setLeaveStatus(id, status) {
    if (pool) {
        await pool.query('UPDATE leave_requests SET status = $2 WHERE id = $1', [id, status]);
        return;
    }
    const row = leaveState.get(id);
    if (!row)
        return;
    leaveState.set(id, { ...row, status });
}
async function getAllLeaves(phone) {
    if (pool) {
        const result = await pool.query(`SELECT id, phone, start_date, end_date, reason, status
       FROM leave_requests
       WHERE phone = $1
       ORDER BY id DESC`, [phone]);
        return result.rows;
    }
    return Array.from(leaveState.values())
        .filter((leave) => leave.phone === phone)
        .sort((a, b) => b.id - a.id);
}
async function cancelLeave(id, phone) {
    if (pool) {
        await pool.query('UPDATE leave_requests SET status = $3 WHERE id = $1 AND phone = $2', [id, phone, 'cancelled']);
        return;
    }
    const row = leaveState.get(id);
    if (!row || row.phone !== phone)
        return;
    leaveState.set(id, { ...row, status: 'cancelled' });
}
async function getDefaultReminderPagi() {
    if (pool) {
        const result = await pool.query("SELECT value FROM settings WHERE key = 'default_reminder_pagi' LIMIT 1");
        return result.rows[0]?.value ?? defaultReminderPagi;
    }
    return defaultReminderPagi;
}
async function getDefaultReminderSore() {
    if (pool) {
        const result = await pool.query("SELECT value FROM settings WHERE key = 'default_reminder_sore' LIMIT 1");
        return result.rows[0]?.value ?? defaultReminderSore;
    }
    return defaultReminderSore;
}
async function setDefaultReminderTime(type, timeValue) {
    if (pool) {
        const key = type === 'pagi' ? 'default_reminder_pagi' : 'default_reminder_sore';
        const oldDefault = type === 'pagi'
            ? await getDefaultReminderPagi()
            : await getDefaultReminderSore();
        await pool.query(`INSERT INTO settings (key, value)
       VALUES ($1, $2)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, timeValue]);
        const field = type === 'pagi' ? 'reminder_pagi' : 'reminder_sore';
        const flag = type === 'pagi' ? 'uses_default_pagi' : 'uses_default_sore';
        const update = await pool.query(`UPDATE users
       SET ${field} = $1
       WHERE ${flag} = TRUE`, [timeValue]);
        return {
            oldDefault,
            newDefault: timeValue,
            updatedCount: update.rowCount ?? 0,
        };
    }
    const oldDefault = type === 'pagi' ? defaultReminderPagi : defaultReminderSore;
    if (type === 'pagi')
        defaultReminderPagi = timeValue;
    else
        defaultReminderSore = timeValue;
    let updatedCount = 0;
    for (const [phone, user] of memoryUsers.entries()) {
        if (type === 'pagi') {
            if ((user.reminder_pagi ?? oldDefault) === oldDefault) {
                updatedCount += 1;
                memoryUsers.set(phone, { ...user, reminder_pagi: timeValue });
            }
        }
        else if ((user.reminder_sore ?? oldDefault) === oldDefault) {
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
async function getAttendanceToday(phone, type, date) {
    if (pool) {
        const result = await pool.query(`SELECT phone, date, type, confirmed_at, method
       FROM attendance_log
       WHERE phone = $1 AND date = $2 AND type = $3
       LIMIT 1`, [phone, date, type]);
        return result.rows[0] ?? null;
    }
    return attendanceState.get(attendanceKey(phone, date, type)) ?? null;
}
async function getAttendanceHistory(phone, limit = 14) {
    if (pool) {
        const result = await pool.query(`SELECT phone, date, type, confirmed_at, method
       FROM attendance_log
       WHERE phone = $1
       ORDER BY date DESC, confirmed_at DESC
       LIMIT $2`, [phone, limit]);
        return result.rows;
    }
    return Array.from(attendanceState.values())
        .filter((row) => row.phone === phone)
        .sort((a, b) => {
        if (a.date === b.date)
            return b.confirmed_at.localeCompare(a.confirmed_at);
        return b.date.localeCompare(a.date);
    })
        .slice(0, limit);
}
async function confirmAttendance(phone, type, method, date, confirmedAt) {
    if (pool) {
        const result = await pool.query(`INSERT INTO attendance_log (phone, date, type, confirmed_at, method)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (phone, date, type)
       DO UPDATE SET confirmed_at = EXCLUDED.confirmed_at, method = EXCLUDED.method
       RETURNING phone, date, type, confirmed_at, method`, [phone, date, type, confirmedAt, method]);
        return result.rows[0];
    }
    const record = { phone, date, type, confirmed_at: confirmedAt, method };
    attendanceState.set(attendanceKey(phone, date, type), record);
    return record;
}
async function upsertAutoResendState(record) {
    if (pool) {
        await pool.query(`INSERT INTO auto_resend_state (phone, date, type, followup_count, max_followups, next_run_at, name)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (phone, date, type)
       DO UPDATE SET followup_count = EXCLUDED.followup_count,
                     max_followups = EXCLUDED.max_followups,
                     next_run_at = EXCLUDED.next_run_at,
                     name = EXCLUDED.name`, [
            record.phone,
            record.date,
            record.type,
            record.followup_count,
            record.max_followups,
            record.next_run_at,
            record.name,
        ]);
        return;
    }
    autoResendState.set(autoResendKey(record.phone, record.date, record.type), record);
}
async function getDueAutoResendStates(nowIso) {
    if (pool) {
        const result = await pool.query(`SELECT phone, date, type, followup_count, max_followups, next_run_at, name
       FROM auto_resend_state
       WHERE next_run_at <= $1`, [nowIso]);
        return result.rows;
    }
    return Array.from(autoResendState.values()).filter((row) => row.next_run_at <= nowIso);
}
async function tryClaimAutoResendState(phone, date, type, expectedCount, nextRunAt) {
    if (pool) {
        const result = await pool.query(`UPDATE auto_resend_state
       SET next_run_at = $5, updated_at = NOW()
       WHERE phone = $1
         AND date = $2
         AND type = $3
         AND followup_count = $4
       RETURNING phone`, [phone, date, type, expectedCount, nextRunAt]);
        return (result.rowCount ?? 0) > 0;
    }
    const key = autoResendKey(phone, date, type);
    const row = autoResendState.get(key);
    if (!row || row.followup_count !== expectedCount)
        return false;
    autoResendState.set(key, { ...row, next_run_at: nextRunAt });
    return true;
}
async function markMessageDispatched(idempotencyKey) {
    if (pool) {
        const result = await pool.query(`INSERT INTO sent_message_log (idempotency_key)
       VALUES ($1)
       ON CONFLICT (idempotency_key) DO NOTHING`, [idempotencyKey]);
        return (result.rowCount ?? 0) > 0;
    }
    if (sentMessageState.has(idempotencyKey))
        return false;
    sentMessageState.add(idempotencyKey);
    return true;
}
async function removeAutoResendState(phone, date, type) {
    if (pool) {
        await pool.query('DELETE FROM auto_resend_state WHERE phone = $1 AND date = $2 AND type = $3', [
            phone,
            date,
            type,
        ]);
        return;
    }
    autoResendState.delete(autoResendKey(phone, date, type));
}
async function getAllActiveUsers() {
    if (pool) {
        const query = 'SELECT phone FROM users WHERE is_active = TRUE';
        const result = await pool.query(query);
        return result.rows;
    }
    return Array.from(memoryUsers.values())
        .filter((user) => user.is_active)
        .map((user) => ({ phone: user.phone }));
}
async function getAllAdmins() {
    if (pool) {
        const result = await pool.query("SELECT phone FROM users WHERE role = 'admin'");
        return result.rows;
    }
    return Array.from(memoryUsers.values())
        .filter((user) => user.role === 'admin')
        .map((user) => ({ phone: user.phone }));
}
async function getUpcomingHolidays(limit = 10) {
    if (pool) {
        const result = await pool.query(`SELECT date, name, is_national
       FROM holidays
       WHERE date >= $1
       ORDER BY date ASC
       LIMIT $2`, [new Date().toISOString().slice(0, 10), limit]);
        return result.rows;
    }
    return Array.from(holidayState.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(0, limit);
}
async function getUserStatsForDate(date) {
    if (pool) {
        const users = await pool.query(`SELECT
         COUNT(*)::text AS total,
         COUNT(*) FILTER (WHERE is_active = TRUE)::text AS active
       FROM users`);
        const leave = await pool.query(`SELECT COUNT(DISTINCT phone)::text AS count
       FROM leave_requests
       WHERE status = 'approved'
         AND start_date <= $1
         AND end_date >= $1`, [date]);
        const pagi = await pool.query(`SELECT COUNT(*)::text AS count
       FROM attendance_log
       WHERE date = $1 AND type = 'pagi'`, [date]);
        const sore = await pool.query(`SELECT COUNT(*)::text AS count
       FROM attendance_log
       WHERE date = $1 AND type = 'sore'`, [date]);
        return {
            totalUsers: Number.parseInt(users.rows[0]?.total ?? '0', 10),
            activeUsers: Number.parseInt(users.rows[0]?.active ?? '0', 10),
            onLeaveToday: Number.parseInt(leave.rows[0]?.count ?? '0', 10),
            attendancePagiToday: Number.parseInt(pagi.rows[0]?.count ?? '0', 10),
            attendanceSoreToday: Number.parseInt(sore.rows[0]?.count ?? '0', 10),
        };
    }
    const users = Array.from(memoryUsers.values());
    const onLeave = new Set(Array.from(leaveState.values())
        .filter((leave) => leave.status === 'approved' && leave.start_date <= date && leave.end_date >= date)
        .map((leave) => leave.phone));
    const attendanceRows = Array.from(attendanceState.values()).filter((row) => row.date === date);
    return {
        totalUsers: users.length,
        activeUsers: users.filter((u) => u.is_active).length,
        onLeaveToday: onLeave.size,
        attendancePagiToday: attendanceRows.filter((row) => row.type === 'pagi').length,
        attendanceSoreToday: attendanceRows.filter((row) => row.type === 'sore').length,
    };
}
