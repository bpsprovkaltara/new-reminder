import * as db from '../../db/database';
import { defaults } from '../../config/defaults';
import { getCurrentDate, getCurrentTime } from '../../config/time';
import { logHandler as logger } from '../../logger';
import { metrics } from '../../metrics';
import { extractBody, getInteractivePayload } from '../../utils/messageBody';
import { sendReminder, stopAutoResend } from '../../modules/scheduler';
import { baileysMessaging } from '../../adapters/messaging/baileys.adapter';
import type { IncomingMessage } from './incoming-message';

export type { IncomingMessage } from './incoming-message';

const ADMIN_COMMANDS = [
  '#users',
  '#adduser',
  '#removeuser',
  '#broadcast',
  '#setdefault',
  '#statuspegawai',
  '#libur',
  '#test',
  '#reminderlist',
  '#reminderadd',
  '#reminderedit',
  '#reminderon',
  '#reminderoff',
  '#remindertest',
] as const;

function normalizePhone(rawPhone: string): string {
  if (rawPhone.startsWith('0')) return `62${rawPhone.slice(1)}`;
  return rawPhone;
}

function isLikelyPhone(raw: string): boolean {
  if (!raw) return false;
  if (raw.includes('@')) return false;
  // Business identity must be a normal phone-like identifier, not LID/internal ids.
  return /^(?:0|62)\d{7,15}$/.test(raw);
}

async function resolvePhone(msg: IncomingMessage): Promise<string> {
  const contact = await msg.getContact();
  const fromUser = msg.from.split('@')[0] || '';
  const candidates = [contact.number || '', fromUser, contact.id?.user || ''];
  for (const candidate of candidates) {
    if (!isLikelyPhone(candidate)) continue;
    return normalizePhone(candidate);
  }
  // Keep unresolved raw identifier (e.g. LID) for optional fallback mapping in handler.
  return fromUser || '';
}

async function shouldSkipRateLimit(phone: string, body: string): Promise<boolean> {
  if (['1', '2', '3', '4'].includes(body)) return true;
  if (/^leave_(ok|no)_\d+$/.test(body)) return true;
  const pending = await db.getPendingReminderContext(phone, getCurrentDate());
  if (pending) return true;
  const flow = await db.getFlowState(phone);
  return flow?.kind === 'registration';
}

async function handleRegistration(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  if (body.startsWith('#')) {
    await msg.reply('Selesaikan pendaftaran dulu dengan mengirimkan nama lengkap.');
    return;
  }

  const name = body.trim();
  if (name.length < 2 || /^\d+$/.test(name)) {
    await msg.reply(defaults.MESSAGES.REGISTRATION_INVALID);
    return;
  }

  await db.upsertUser(phone, name, phone === defaults.PRIMARY_ADMIN ? 'admin' : 'user');
  await db.clearFlowState(phone);
  await msg.reply(`Pendaftaran berhasil. Selamat datang, ${name}. Ketik #help untuk panduan.`);
}

async function cmdHelp(msg: IncomingMessage, phone: string): Promise<void> {
  const isAdmin = await db.isAdmin(phone);
  const lines = [
    'Panduan Reminder Kegiatan BPS',
    '',
    'Perintah user:',
    '- #help',
    '- #status',
    '- #jadwal',
    '- #setwaktu pagi/sore HH:MM (kompatibilitas)',
    '- #hari [1,2,3,4,5]',
    '- #maxpengingat [1-10|reset]',
    '- #nama [Nama Baru]',
    '- #pause',
    '- #resume',
    '- #riwayat',
    '- #izin [tanggal/range] alasan',
    '- #waktu',
    '- #rekapmingguan',
    '',
    'Quick reply reminder:',
    '- 1 = Sudah selesai',
    '- 2 = Ingatkan nanti',
    '- 3 = Cuti',
    '- 4 = Perjadin',
  ];

  if (isAdmin) {
    lines.push(
      '',
      'Perintah admin:',
      '- #users',
      '- #adduser',
      '- #removeuser',
      '- #broadcast',
      '- #setdefault',
      '- #libur',
      '- #statuspegawai',
      '- #test',
      '- #reminderlist',
      '- #reminderadd',
      '- #reminderedit',
      '- #reminderon',
      '- #reminderoff',
      '- #remindertest',
    );
  }
  await msg.reply(lines.join('\n'));
}

async function cmdStatus(msg: IncomingMessage, phone: string): Promise<void> {
  const user = await db.getUser(phone);
  const name = user?.name ?? phone;
  const date = getCurrentDate();
  const holiday = await db.getHoliday(date);
  const leave = await db.getActiveLeaves(phone, date);
  const definitions = await db.listReminderDefinitions(false);
  const completionRows = await Promise.all(
    definitions.map(async (definition) => ({
      definition,
      completion: await db.getReminderCompletion(phone, definition.id, date),
    })),
  );

  if (holiday) {
    await msg.reply(
      [
        'Status hari ini:',
        `- User: ${name}`,
        `- Tanggal: ${date}`,
        `- Hari libur: ${holiday.name}`,
        '- Reminder dilewati pada hari libur.',
      ].join('\n'),
    );
    return;
  }

  if (leave.length > 0) {
    await msg.reply(
      [
        'Status hari ini:',
        `- User: ${name}`,
        `- Tanggal: ${date}`,
        `- Izin/Cuti: ${leave[0].reason}`,
        '- Reminder dinonaktifkan pada periode izin yang disetujui.',
      ].join('\n'),
    );
    return;
  }

  await msg.reply(
    [
      'Status saat ini:',
      `- User: ${name}`,
      `- Tanggal: ${date}`,
      `- Waktu: ${getCurrentTime()}`,
      ...completionRows.map(({ definition, completion }) => `- ${definition.title}: ${completion ? `sudah (${completion.confirmed_at})` : 'belum'}`),
    ].join('\n'),
  );
}

async function cmdWaktu(msg: IncomingMessage): Promise<void> {
  await msg.reply(`Waktu sistem: ${getCurrentDate()} ${getCurrentTime()} WITA`);
}

async function cmdJadwal(msg: IncomingMessage, phone: string): Promise<void> {
  const user = await db.getUser(phone);
  if (!user) {
    await msg.reply('User tidak ditemukan.');
    return;
  }
  const reminders = await db.listReminderDefinitions(false);
  const reminderLines = reminders.map((reminder) => {
    let days: number[] = [];
    try {
      days = JSON.parse(reminder.days) as number[];
    } catch {
      days = [...defaults.HARI_KERJA];
    }
    return `- ${reminder.title}: ${reminder.time} (${days.map((d) => defaults.HARI_NAMES[d]).join(', ')})`;
  });
  await msg.reply(
    [
      'Jadwal reminder:',
      ...reminderLines,
      `- Max pengingat susulan: ${user.max_followups ?? 1}`,
    ].join('\n'),
  );
}

function isValidTime(value: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(value)) return false;
  const [h, m] = value.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

async function cmdSetWaktu(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 3) {
    await msg.reply('Format: #setwaktu <pagi|sore> <HH:MM>');
    return;
  }
  const type = parts[1]?.toLowerCase();
  const value = parts[2];
  if (type !== 'pagi' && type !== 'sore') {
    await msg.reply('Tipe waktu harus pagi atau sore.');
    return;
  }
  if (!isValidTime(value)) {
    await msg.reply('Format waktu tidak valid, gunakan HH:MM.');
    return;
  }
  const reminderId = type === 'pagi' ? 'absen_pagi' : 'absen_sore';
  const reminders = await db.listReminderDefinitions(true);
  const existing = reminders.find((item) => item.id === reminderId);
  if (!existing) {
    await msg.reply(`Reminder bawaan ${reminderId} tidak ditemukan.`);
    return;
  }
  await db.upsertReminderDefinition({ ...existing, time: value });
  await msg.reply(`Waktu reminder ${type} diatur ke ${value}.`);
}

async function cmdHari(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    const user = await db.getUser(phone);
    const raw = user?.hari_kerja ?? JSON.stringify(defaults.HARI_KERJA);
    let days: number[] = [...defaults.HARI_KERJA];
    try {
      days = JSON.parse(raw) as number[];
    } catch {
      // keep default
    }
    await msg.reply(`Hari kerja aktif: ${days.map((d) => defaults.HARI_NAMES[d]).join(', ')}`);
    return;
  }

  const csv = parts[1].split(',').map((v) => Number.parseInt(v, 10));
  const valid = csv.length > 0 && csv.every((v) => Number.isInteger(v) && v >= 1 && v <= 7);
  if (!valid) {
    await msg.reply('Format #hari tidak valid. Gunakan angka 1..7, contoh: #hari 1,2,3,4,5');
    return;
  }
  const jsDays = csv.map((v) => (v === 7 ? 0 : v));
  await db.updateUserSetting(phone, 'hari_kerja', JSON.stringify(jsDays));
  await msg.reply(`Hari kerja diperbarui: ${jsDays.map((d) => defaults.HARI_NAMES[d]).join(', ')}`);
}

async function cmdMaxPengingat(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    const user = await db.getUser(phone);
    await msg.reply(`Max pengingat susulan saat ini: ${user?.max_followups ?? 1}`);
    return;
  }
  const value = parts[1]?.toLowerCase();
  if (value === 'reset' || value === 'default') {
    await db.updateUserSetting(phone, 'max_followups', 1);
    await msg.reply('Max pengingat susulan direset ke default (1).');
    return;
  }
  const count = Number.parseInt(value, 10);
  if (Number.isNaN(count) || count < 1 || count > 10) {
    await msg.reply('Nilai maxpengingat harus 1-10 atau reset.');
    return;
  }
  await db.updateUserSetting(phone, 'max_followups', count);
  await msg.reply(`Max pengingat susulan diatur ke ${count}.`);
}

async function cmdNama(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const nameInput = body.slice('#nama'.length).trim();
  if (!nameInput) {
    const user = await db.getUser(phone);
    await msg.reply(`Nama saat ini: ${user?.name ?? '-'}`);
    return;
  }
  if (nameInput.length < 2) {
    await msg.reply('Nama minimal 2 karakter.');
    return;
  }
  const user = await db.getUser(phone);
  if (!user) {
    await msg.reply('User belum terdaftar.');
    return;
  }
  await db.upsertUser(phone, nameInput, user.role);
  await msg.reply(`Nama berhasil diubah menjadi ${nameInput}.`);
}

async function cmdPause(msg: IncomingMessage, phone: string): Promise<void> {
  await db.updateUserSetting(phone, 'is_active', false);
  await msg.reply('Reminder dinonaktifkan sementara. Gunakan #resume untuk mengaktifkan kembali.');
}

async function cmdResume(msg: IncomingMessage, phone: string): Promise<void> {
  await db.updateUserSetting(phone, 'is_active', true);
  await msg.reply('Reminder diaktifkan kembali.');
}

async function cmdRiwayat(msg: IncomingMessage, phone: string): Promise<void> {
  const rows = await db.getReminderHistory(phone, 14);
  if (rows.length === 0) {
    await msg.reply('Belum ada riwayat penyelesaian reminder.');
    return;
  }
  const definitions = await db.listReminderDefinitions(true);
  const titleById = new Map(definitions.map((item) => [item.id, item.title]));
  const lines = ['Riwayat reminder:'];
  rows.forEach((row, idx) => {
    lines.push(`${idx + 1}. ${row.date} ${titleById.get(row.reminder_id) ?? row.reminder_id} - ${row.confirmed_at} (${row.method})`);
  });
  await msg.reply(lines.join('\n'));
}

async function notifyLeaveRequestAdmins(
  leaveId: number,
  userPhone: string,
  startDate: string,
  endDate: string,
  reason: string,
): Promise<void> {
  const user = await db.getUser(userPhone);
  const name = user?.name ?? userPhone;
  const admins = await db.getAllAdmins();
  const targets = new Set<string>();
  if (defaults.PRIMARY_ADMIN) targets.add(defaults.PRIMARY_ADMIN);
  for (const admin of admins) {
    if (admin.phone) targets.add(admin.phone);
  }
  const text = [
    'Izin menunggu persetujuan',
    `User: ${name} (${userPhone})`,
    `Periode: ${startDate} s/d ${endDate}`,
    `Alasan: ${reason}`,
    '',
    `Balas leave_ok_${leaveId} untuk setujui`,
    `Balas leave_no_${leaveId} untuk tolak`,
  ].join('\n');
  for (const to of targets) {
    await baileysMessaging.sendText(to, text);
  }
}

async function handleLeaveApproval(
  msg: IncomingMessage,
  adminPhone: string,
  action: 'leave_ok' | 'leave_no',
  leaveId: number,
): Promise<void> {
  if (!(await db.isAdmin(adminPhone))) {
    await msg.reply('Hanya admin yang bisa memproses persetujuan izin.');
    return;
  }
  const row = await db.getLeaveById(leaveId);
  if (!row || row.status !== 'pending') {
    await msg.reply('Permintaan izin tidak ditemukan atau sudah diproses.');
    return;
  }
  if (action === 'leave_no') {
    await db.setLeaveStatus(leaveId, 'cancelled');
    await baileysMessaging.sendText(
      row.phone,
      `Izin ditolak admin untuk periode ${row.start_date} s/d ${row.end_date}.`,
    );
    await msg.reply('Permintaan izin ditolak.');
    return;
  }
  await db.setLeaveStatus(leaveId, 'approved');
  await stopAutoResend(row.phone, 'absen_pagi', row.start_date);
  await stopAutoResend(row.phone, 'absen_sore', row.start_date);
  await baileysMessaging.sendText(
    row.phone,
    `Izin disetujui admin untuk periode ${row.start_date} s/d ${row.end_date}.`,
  );
  await msg.reply('Permintaan izin disetujui.');
}

async function cmdIzin(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const text = body.slice('#izin'.length).trim();
  if (!text) {
    const leaves = await db.getAllLeaves(phone);
    if (leaves.length === 0) {
      await msg.reply('Belum ada izin tercatat. Contoh: #izin 2026-04-25 Sakit');
      return;
    }
    const lines = ['Riwayat izin:'];
    leaves.slice(0, 10).forEach((leave, idx) => {
      lines.push(`${idx + 1}. ${leave.start_date} s/d ${leave.end_date} - ${leave.reason} (${leave.status})`);
    });
    await msg.reply(lines.join('\n'));
    return;
  }

  if (text.toLowerCase().startsWith('batal')) {
    const leaves = await db.getAllLeaves(phone);
    const active = leaves.filter((leave) => leave.status === 'approved' || leave.status === 'pending');
    if (active.length === 0) {
      await msg.reply('Tidak ada izin aktif untuk dibatalkan.');
      return;
    }
    const parts = text.split(/\s+/);
    const selected = Number.parseInt(parts[1] ?? '', 10);
    if (Number.isNaN(selected)) {
      const lines = ['Pilih izin yang ingin dibatalkan:'];
      active.forEach((leave, index) => {
        lines.push(`${index + 1}. ${leave.start_date} s/d ${leave.end_date} (${leave.reason})`);
      });
      lines.push('Gunakan: #izin batal <nomor>');
      await msg.reply(lines.join('\n'));
      return;
    }
    const target = active[selected - 1];
    if (!target) {
      await msg.reply(`Nomor tidak valid. Pilih 1 sampai ${active.length}.`);
      return;
    }
    await db.cancelLeave(target.id, phone);
    await msg.reply(`Izin dibatalkan untuk ${target.start_date} s/d ${target.end_date}.`);
    return;
  }

  const parts = text.split(/\s+/);
  const dateInput = parts[0];
  const reason = parts.slice(1).join(' ');
  if (!reason) {
    await msg.reply('Alasan izin harus diisi. Contoh: #izin 2026-04-25 Sakit');
    return;
  }

  let startDate = dateInput;
  let endDate = dateInput;
  if (dateInput.includes('..')) {
    const [start, end] = dateInput.split('..');
    startDate = start;
    if (end.includes('-')) endDate = end;
    else {
      const [year, month] = start.split('-');
      endDate = `${year}-${month}-${end.padStart(2, '0')}`;
    }
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    await msg.reply('Format tanggal tidak valid. Gunakan YYYY-MM-DD atau YYYY-MM-DD..DD');
    return;
  }
  if (endDate < startDate) {
    await msg.reply('Tanggal akhir tidak boleh sebelum tanggal mulai.');
    return;
  }
  const overlap = await db.findOverlappingLeave(phone, startDate, endDate);
  if (overlap) {
    await msg.reply('Ada izin lain yang overlap pada periode tersebut.');
    return;
  }

  const status: db.LeaveStatus = 'pending';
  const leaveId = await db.addLeaveRequest(phone, startDate, endDate, reason, status);
  await notifyLeaveRequestAdmins(leaveId, phone, startDate, endDate, reason);
  await msg.reply(
    `Permintaan izin dikirim ke admin.\nPeriode: ${startDate} s/d ${endDate}\nAlasan: ${reason}`,
  );
}

async function cmdUsers(msg: IncomingMessage): Promise<void> {
  const users = await db.getAllUsers();
  if (users.length === 0) {
    await msg.reply('Belum ada user terdaftar.');
    return;
  }
  const lines = [`Daftar user (${users.length}):`];
  users.slice(0, 50).forEach((user, idx) => {
    lines.push(`${idx + 1}. ${user.name} (${user.phone}) [${user.role}] ${user.is_active ? 'aktif' : 'nonaktif'}`);
  });
  await msg.reply(lines.join('\n'));
}

async function cmdAddUser(msg: IncomingMessage, body: string): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 3) {
    await msg.reply('Format: #adduser 628xxxx Nama Lengkap');
    return;
  }
  let phone = parts[1].replace(/^\+/, '');
  if (phone.startsWith('0')) phone = `62${phone.slice(1)}`;
  if (!/^62\d{8,13}$/.test(phone)) {
    await msg.reply('Nomor tidak valid. Gunakan format 62xxxx');
    return;
  }
  const name = parts.slice(2).join(' ');
  await db.upsertUser(phone, name, 'user');
  await msg.reply(`User ${name} (${phone}) berhasil ditambahkan/diperbarui.`);
}

async function cmdRemoveUser(msg: IncomingMessage, body: string): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    await msg.reply('Format: #removeuser 628xxxx');
    return;
  }
  let phone = parts[1].replace(/^\+/, '');
  if (phone.startsWith('0')) phone = `62${phone.slice(1)}`;
  const user = await db.getUser(phone);
  if (!user) {
    await msg.reply('User tidak ditemukan.');
    return;
  }
  if (user.role === 'admin') {
    await msg.reply('User admin tidak dapat dihapus via command ini.');
    return;
  }
  await db.removeUser(phone);
  await msg.reply(`User ${user.name} (${phone}) dihapus.`);
}

async function cmdBroadcast(msg: IncomingMessage, senderPhone: string, body: string): Promise<void> {
  const text = body.slice('#broadcast'.length).trim();
  if (!text) {
    await msg.reply('Format: #broadcast <pesan>');
    return;
  }
  const users = await db.getAllActiveUsers();
  let sent = 0;
  for (const user of users) {
    if (user.phone === senderPhone || user.phone === defaults.BOT_PHONE) continue;
    const ok = await baileysMessaging.sendText(user.phone, `📢 *[BROADCAST]*\n\n${text}`);
    if (ok) sent += 1;
  }
  await msg.reply(`Broadcast selesai. Terkirim ke ${sent} user.`);
}

async function cmdSetDefault(msg: IncomingMessage, body: string): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 3) {
    const pagi = await db.getDefaultReminderPagi();
    const sore = await db.getDefaultReminderSore();
    await msg.reply(`Default saat ini\n- Pagi: ${pagi}\n- Sore: ${sore}\nFormat: #setdefault <pagi|sore> <HH:MM>`);
    return;
  }
  const type = parts[1].toLowerCase();
  const value = parts[2];
  if (type !== 'pagi' && type !== 'sore') {
    await msg.reply('Tipe harus pagi atau sore.');
    return;
  }
  if (!isValidTime(value)) {
    await msg.reply('Format waktu tidak valid. Gunakan HH:MM.');
    return;
  }
  const result = await db.setDefaultReminderTime(type, value);
  const reminderId = type === 'pagi' ? 'absen_pagi' : 'absen_sore';
  const reminders = await db.listReminderDefinitions(true);
  const existing = reminders.find((item) => item.id === reminderId);
  if (existing) {
    await db.upsertReminderDefinition({ ...existing, time: value });
  }
  await msg.reply(`Default ${type} diubah ${result.oldDefault} -> ${result.newDefault}.`);
}

async function cmdLibur(msg: IncomingMessage, body: string): Promise<void> {
  const text = body.slice('#libur'.length).trim();
  if (!text) {
    const holidays = await db.getUpcomingHolidays(10);
    if (holidays.length === 0) {
      await msg.reply('Belum ada hari libur tercatat.');
      return;
    }
    const lines = ['Hari libur mendatang:'];
    holidays.forEach((holiday) => {
      lines.push(`- ${holiday.date}: ${holiday.name}`);
    });
    await msg.reply(lines.join('\n'));
    return;
  }
  const parts = text.split(/\s+/);
  const date = parts[0];
  const name = parts.slice(1).join(' ');
  if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    await msg.reply('Format: #libur YYYY-MM-DD Keterangan');
    return;
  }
  await db.addHoliday(date, name, false);
  await msg.reply(`Hari libur ditambahkan: ${date} - ${name}`);
}

async function cmdStatusPegawai(msg: IncomingMessage): Promise<void> {
  const users = await db.getAllUsers();
  const date = getCurrentDate();
  const stats = await db.getUserStatsForDate(date);
  await msg.reply(
    [
      `Status pegawai ${date}`,
      `- Total user: ${users.length}`,
      ...stats.completionSummary.map((item) => `- ${item.title}: ${item.count}`),
    ].join('\n'),
  );
}

async function cmdTest(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const parts = body.toLowerCase().split(/\s+/);
  const reminderId = parts[1] || 'absen_pagi';
  const reminders = await db.listReminderDefinitions(true);
  const reminder = reminders.find((item) => item.id === reminderId);
  if (!reminder) {
    await msg.reply(`Reminder tidak ditemukan: ${reminderId}`);
    return;
  }
  const user = await db.getUser(phone);
  const name = user?.name ?? phone;
  const max = reminder.max_followups ?? user?.max_followups ?? 1;
  const ok = await sendReminder(phone, reminder, name, max);
  if (ok) {
    await msg.reply(`Reminder test ${reminder.title} berhasil dikirim.`);
  } else {
    await msg.reply('Gagal mengirim reminder test. Pastikan koneksi WhatsApp siap.');
  }
}

function parseReminderDays(daysRaw: string): number[] | null {
  const parsed = daysRaw.split(',').map((item) => Number.parseInt(item.trim(), 10));
  if (parsed.length === 0 || parsed.some((day) => Number.isNaN(day) || day < 0 || day > 6)) {
    return null;
  }
  return parsed;
}

async function cmdReminderList(msg: IncomingMessage): Promise<void> {
  const reminders = await db.listReminderDefinitions(true);
  if (reminders.length === 0) {
    await msg.reply('Belum ada reminder terdaftar.');
    return;
  }
  const lines = ['Daftar reminder:'];
  reminders.forEach((reminder) => {
    let daysLabel = reminder.days;
    try {
      const days = JSON.parse(reminder.days) as number[];
      daysLabel = days.map((day) => defaults.HARI_NAMES[day]).join(',');
    } catch {
      // keep raw label
    }
    lines.push(`- ${reminder.id} | ${reminder.title} | ${reminder.time} | ${daysLabel} | ${reminder.is_active ? 'aktif' : 'nonaktif'}`);
  });
  await msg.reply(lines.join('\n'));
}

async function cmdReminderAdd(msg: IncomingMessage, body: string): Promise<void> {
  const text = body.slice('#reminderadd'.length).trim();
  const parts = text.split('|').map((item) => item.trim());
  if (parts.length < 5) {
    await msg.reply('Format: #reminderadd id|judul|HH:MM|1,2,3,4,5|template pesan');
    return;
  }
  const [id, title, time, daysRaw, ...templateParts] = parts;
  if (!/^[a-z0-9_]+$/.test(id)) {
    await msg.reply('ID reminder hanya boleh huruf kecil, angka, underscore.');
    return;
  }
  if (!isValidTime(time)) {
    await msg.reply('Format waktu tidak valid, gunakan HH:MM.');
    return;
  }
  const days = parseReminderDays(daysRaw);
  if (!days) {
    await msg.reply('Format hari tidak valid. Gunakan 0..6, contoh 1,2,3,4,5');
    return;
  }
  const template = templateParts.join('|');
  await db.upsertReminderDefinition({
    id,
    title,
    time,
    days: JSON.stringify(days),
    message_template: template,
    target: 'all_active',
    max_followups: 1,
    is_active: true,
  });
  await msg.reply(`Reminder ${id} berhasil ditambahkan.`);
}

async function cmdReminderEdit(msg: IncomingMessage, body: string): Promise<void> {
  const text = body.slice('#reminderedit'.length).trim();
  const parts = text.split('|').map((item) => item.trim());
  if (parts.length < 5) {
    await msg.reply('Format: #reminderedit id|judul|HH:MM|1,2,3,4,5|template pesan');
    return;
  }
  const [id, title, time, daysRaw, ...templateParts] = parts;
  const reminders = await db.listReminderDefinitions(true);
  const existing = reminders.find((item) => item.id === id);
  if (!existing) {
    await msg.reply(`Reminder ${id} tidak ditemukan.`);
    return;
  }
  if (!isValidTime(time)) {
    await msg.reply('Format waktu tidak valid, gunakan HH:MM.');
    return;
  }
  const days = parseReminderDays(daysRaw);
  if (!days) {
    await msg.reply('Format hari tidak valid. Gunakan 0..6, contoh 1,2,3,4,5');
    return;
  }
  await db.upsertReminderDefinition({
    ...existing,
    title,
    time,
    days: JSON.stringify(days),
    message_template: templateParts.join('|'),
  });
  await msg.reply(`Reminder ${id} berhasil diperbarui.`);
}

async function cmdReminderToggle(msg: IncomingMessage, body: string, isActive: boolean): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    await msg.reply(`Format: ${isActive ? '#reminderon' : '#reminderoff'} <id>`);
    return;
  }
  const ok = await db.setReminderDefinitionActive(parts[1], isActive);
  if (!ok) {
    await msg.reply(`Reminder ${parts[1]} tidak ditemukan.`);
    return;
  }
  await msg.reply(`Reminder ${parts[1]} ${isActive ? 'diaktifkan' : 'dinonaktifkan'}.`);
}

async function handleQuickReply(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const user = await db.getUser(phone);
  const name = user?.name ?? 'kamu';
  const currentDate = getCurrentDate();
  const reminderId = await db.getPendingReminderContext(phone, currentDate);
  const resolvedReminderId = reminderId ?? 'absen_pagi';
  const definitions = await db.listReminderDefinitions(true);
  const reminder = definitions.find((item) => item.id === resolvedReminderId);
  const reminderLabel = reminder?.title ?? resolvedReminderId;
  if (body === '1') {
    const existing = await db.getReminderCompletion(phone, resolvedReminderId, currentDate);
    if (existing) {
      await msg.reply(
        defaults.MESSAGES.ALREADY_CONFIRMED
          .replace('{type}', reminderLabel)
          .replace('{time}', existing.confirmed_at),
      );
      return;
    }
    const confirmed = await db.confirmReminderCompletion(
      phone,
      resolvedReminderId,
      'manual',
      currentDate,
      getCurrentTime(),
    );
    await db.clearPendingReminderContext(phone, currentDate);
    await stopAutoResend(phone, resolvedReminderId, currentDate);
    await msg.reply(
      defaults.MESSAGES.CONFIRMED
        .replace('{type}', reminderLabel)
        .replace('{name}', name)
        .replace('{time}', confirmed.confirmed_at),
    );
    return;
  }
  if (body === '2') {
    await msg.reply(defaults.MESSAGES.SNOOZED.replace('{name}', name));
    return;
  }
  if (body === '3') {
    await msg.reply('Flow cuti cepat diterima. Tahap leave flow detail akan diimplementasikan berikutnya.');
    return;
  }
  await msg.reply('Flow perjadin cepat diterima. Tahap leave flow detail akan diimplementasikan berikutnya.');
}

export async function setPendingReminder(phone: string, reminderId: string): Promise<void> {
  await db.setPendingReminderContext(phone, reminderId, getCurrentDate());
}

export async function clearPendingStates(): Promise<void> {
  await db.clearAllPendingReminderContexts();
}

async function handleCommand(msg: IncomingMessage, phone: string, body: string): Promise<void> {
  const cmd = body.toLowerCase().split(/\s+/)[0];
  if ((ADMIN_COMMANDS as readonly string[]).includes(cmd) && !(await db.isAdmin(phone))) {
    await msg.reply('Perintah ini khusus admin.');
    return;
  }

  if (cmd === '#help') {
    await cmdHelp(msg, phone);
    return;
  }
  if (cmd === '#status') {
    await cmdStatus(msg, phone);
    return;
  }
  if (cmd === '#jadwal') {
    await cmdJadwal(msg, phone);
    return;
  }
  if (cmd === '#setwaktu') {
    await cmdSetWaktu(msg, phone, body);
    return;
  }
  if (cmd === '#hari') {
    await cmdHari(msg, phone, body);
    return;
  }
  if (cmd === '#maxpengingat') {
    await cmdMaxPengingat(msg, phone, body);
    return;
  }
  if (cmd === '#izin') {
    await cmdIzin(msg, phone, body);
    return;
  }
  if (cmd === '#waktu') {
    await cmdWaktu(msg);
    return;
  }
  if (cmd === '#nama') {
    await cmdNama(msg, phone, body);
    return;
  }
  if (cmd === '#pause') {
    await cmdPause(msg, phone);
    return;
  }
  if (cmd === '#resume') {
    await cmdResume(msg, phone);
    return;
  }
  if (cmd === '#riwayat') {
    await cmdRiwayat(msg, phone);
    return;
  }
  if (cmd === '#users') {
    await cmdUsers(msg);
    return;
  }
  if (cmd === '#adduser') {
    await cmdAddUser(msg, body);
    return;
  }
  if (cmd === '#removeuser') {
    await cmdRemoveUser(msg, body);
    return;
  }
  if (cmd === '#broadcast') {
    await cmdBroadcast(msg, phone, body);
    return;
  }
  if (cmd === '#setdefault') {
    await cmdSetDefault(msg, body);
    return;
  }
  if (cmd === '#libur') {
    await cmdLibur(msg, body);
    return;
  }
  if (cmd === '#statuspegawai') {
    await cmdStatusPegawai(msg);
    return;
  }
  if (cmd === '#test') {
    await cmdTest(msg, phone, body);
    return;
  }
  if (cmd === '#reminderlist') {
    await cmdReminderList(msg);
    return;
  }
  if (cmd === '#reminderadd') {
    await cmdReminderAdd(msg, body);
    return;
  }
  if (cmd === '#reminderedit') {
    await cmdReminderEdit(msg, body);
    return;
  }
  if (cmd === '#reminderon') {
    await cmdReminderToggle(msg, body, true);
    return;
  }
  if (cmd === '#reminderoff') {
    await cmdReminderToggle(msg, body, false);
    return;
  }
  if (cmd === '#remindertest') {
    await cmdTest(msg, phone, body.replace('#remindertest', '#test'));
    return;
  }
  if (cmd === defaults.WEEKLY_RECAP_CMD) {
    await msg.reply('Fitur rekap mingguan akan diimplementasikan pada tahap scheduler report.');
    return;
  }
  await msg.reply('Perintah belum tersedia. Ketik #help untuk melihat daftar perintah.');
}

export async function handleMessage(msg: IncomingMessage): Promise<void> {
  if (msg.from.endsWith('@g.us')) return;
  if (msg.from === 'status@broadcast') return;

  const body = extractBody(msg);
  const resolvedPhone = await resolvePhone(msg);
  const interactive = getInteractivePayload(msg);
  const correlationId = msg.id || `${resolvedPhone}-${Date.now()}`;

  let phone = resolvedPhone;
  if (!isLikelyPhone(phone) && msg.from.endsWith('@lid')) {
    // Controlled fallback: when a LID-only sender is observed and there is exactly one
    // active user in DB, map it to that user so commands keep working.
    const activeUsers = await db.getAllActiveUsers();
    if (activeUsers.length === 1) {
      phone = activeUsers[0].phone;
    }
  }

  logger.info({ correlationId, from: msg.from, resolvedPhone, phone, body, interactive }, '[Handler] Message received');

  if (!isLikelyPhone(phone)) {
    logger.warn({ correlationId, from: msg.from }, '[Handler] Ignoring message: unresolved phone identity');
    return;
  }

  // WhatsApp can emit history/push notifications with an empty `body`.
  // Ignore those to avoid creating registration flow state for non-user messages.
  if (!interactive && body.length === 0) return;

  const skipRate = await shouldSkipRateLimit(phone, body);
  if (!skipRate) {
    const limit = await db.checkRateLimit(
      phone,
      defaults.RATE_LIMIT_MAX_MESSAGES,
      defaults.RATE_LIMIT_WINDOW_SECONDS,
    );
    if (!limit.allowed) {
      metrics.rateLimitDenied.inc();
      await msg.reply(defaults.MESSAGES.RATE_LIMIT_EXCEEDED.replace('{seconds}', String(limit.resetIn)));
      return;
    }
  }

  const flow = await db.getFlowState(phone);
  if (flow?.kind === 'registration') {
    await handleRegistration(msg, phone, body);
    return;
  }

  const user = await db.getUser(phone);
  if (interactive && /^(leave_ok|leave_no)_\d+$/.test(interactive)) {
    const match = /^(leave_ok|leave_no)_(\d+)$/.exec(interactive);
    if (match) {
      const action = match[1] as 'leave_ok' | 'leave_no';
      const leaveId = Number.parseInt(match[2], 10);
      await handleLeaveApproval(msg, phone, action, leaveId);
      return;
    }
  }

  if (!user) {
    // `flow_state.phone` has a foreign key to `users(phone)`.
    // Unknown WhatsApp users must be created first; otherwise the INSERT into
    // `flow_state` fails and breaks the connection/request handling.
    await db.upsertUser(
      phone,
      // Placeholder name; registration flow will overwrite it when the user sends their full name.
      phone,
      phone === defaults.PRIMARY_ADMIN ? 'admin' : 'user',
    );
    await db.saveFlowState(phone, 'registration', {});
    await msg.reply(defaults.MESSAGES.REGISTRATION_WELCOME);
    return;
  }

  if (['1', '2', '3', '4'].includes(body)) {
    await handleQuickReply(msg, phone, body);
    return;
  }

  if (body.startsWith('#')) {
    await handleCommand(msg, phone, body);
    return;
  }

  if (body.length > 0) {
    await msg.reply('Ketik #help untuk melihat panduan perintah.');
  }
}

