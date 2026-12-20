import * as db from '../../db/database';
import { defaults } from '../../config/defaults';
import { getCurrentDate, getCurrentTime } from '../../config/time';
import { logHandler as logger } from '../../logger';
import { metrics } from '../../metrics';
import { extractBody, getInteractivePayload } from '../../utils/messageBody';
import { dispatchInitial, stopFollowups } from '../../modules/reminder-delivery';
import { baileysMessaging } from '../../adapters/messaging/baileys.adapter';
import {
  clearReachOut,
} from '../../infra/reachout-suppression';
import { enqueueBroadcast } from '../../queues/notification-queue';
import { operationalSettings } from '../../services/operational-settings.service';
import { env } from '../../config/env';
import { redactInboundMessageLog } from '../../services/log-redaction.service';
import { isLikelyPhone, resolvePhone } from '../../services/phone-resolution.service';
import { normalizePhone as normalizeUserPhone } from '../../services/user-import.service';
import { selectBlastRecipients } from '../../services/blast.service';
import { isMenaraSyncConfigured } from '../../services/menara-sync.service';
import { addDaysIso, parseMuteArgs } from '../../services/mute-window.service';
import {
  matchesAcknowledgement,
  renderReminderTemplate,
  resolveEffectiveReminderPolicy,
  type ReminderPolicySettings,
} from '../../services/reminder-schedule.service';
import { buildBotVcard } from '../../services/vcard.service';
import { tryAcquireUnknownSenderReplyCooldown } from '../../infra/unknown-sender-cooldown';
import { wa } from '../../modules/whatsapp';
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
  '#syncholiday',
] as const;

// Phone identity helpers (normalizePhone, isLikelyPhone, resolvePhone) live in
// services/phone-resolution.service.ts — extracted verbatim (audit C1).

/** WhatsApp admin mutations are audited like dashboard ones; the actor is the admin's phone. */
async function auditWhatsappAdmin(
  actorPhone: string,
  action: string,
  targetType: string,
  targetId: string | null,
  metadata: Record<string, string | number | boolean> = {},
): Promise<void> {
  await db.writeAdminAudit({
    actorAdminId: null,
    actorApiKeyId: null,
    action,
    targetType,
    targetId,
    metadata: { ...metadata, actorPhone, channel: 'whatsapp' },
  });
}

async function shouldSkipRateLimit(
  phone: string,
  body: string,
): Promise<boolean> {
  if (/^leave_(ok|no)_\d+$/.test(body)) return true;
  const pendings = await db.listPendingReminders(phone, getCurrentDate());
  return pendings.length > 0;
}

async function handleRegistration(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  if (body.startsWith('#')) {
    await msg.reply(
      'Selesaikan pendaftaran dulu dengan mengirimkan nama lengkap.',
    );
    return;
  }

  const name = body.trim();
  if (name.length < 2 || name.length > 80 || /^\d+$/.test(name)) {
    await msg.reply(defaults.MESSAGES.REGISTRATION_INVALID);
    return;
  }

  await db.upsertUser(
    phone,
    name,
    phone === defaults.PRIMARY_ADMIN ? 'admin' : 'user',
  );
  await db.promoteUserToVerified(phone);
  await db.clearFlowState(phone);
  await msg.reply(
    `🎉 *Pendaftaran berhasil!*\n\nSelamat datang, *${name}*.\nKetik *#help* untuk melihat panduan lengkap.`,
  );
}

async function cmdHelp(msg: IncomingMessage, phone: string): Promise<void> {
  const isAdmin = await db.isAdmin(phone);
  const lines = [
    '📋 *Panduan Bot Reminder*',
    '─────────────────────────',
    '',
    '✅ *Konfirmasi Pengingat*',
    '• Balas pesan pengingat dengan teks/emoji apa saja (mis. *siap*, *sudah*, *ok*, 👍) atau kutip (reply) pesan tertentu untuk konfirmasi.',
    '',
    '🔇 *Mute Window (Cuti / Izin / Jeda)*',
    '• *#cuti* [durasi|hari|tanggal] — mute reminder (alias: *#izin*, *#jeda*)',
    '• *#aktif* — akhiri mute lebih awal (alias: *#resume*, *#on*)',
    '',
    '👤 *Informasi & Pengaturan*',
    '• *#help* — panduan ini',
    '• *#status* — status penyelesaian reminder hari ini',
    '• *#jadwal* — lihat jadwal reminder',
    '• *#riwayat* — riwayat 14 hari terakhir',
    '• *#nama* [Nama Baru] — ubah nama (non-Menara)',
    '• *#hari* [1,2,3,4,5] — atur hari kerja',
    '• *#maxpengingat* [1-10|reset] — jumlah pengingat susulan',
    '• *#waktu* — cek waktu sistem',
  ];

  if (isAdmin) {
    lines.push(
      '',
      '🔐 *Perintah Admin*',
      '• *#users* — daftar semua user',
      '• *#adduser* 628xxx Nama — tambah user',
      '• *#removeuser* 628xxx — hapus user',
      '• *#statuspegawai* — status absen semua pegawai',
      '• *#broadcast* pesan — kirim pesan massal',
      '• *#setdefault* pagi/sore HH:MM — atur waktu default',
      '• *#libur* [YYYY-MM-DD Keterangan] — kelola hari libur',
      '• *#syncholiday* — sinkronisasi libur nasional',
      '• *#reminderlist* — daftar semua reminder',
      '• *#reminderadd* — tambah reminder',
      '• *#reminderedit* — edit reminder',
      '• *#reminderon* / *#reminderoff* — aktif/nonaktifkan',
      '• *#test* [reminder-id] — kirim test reminder',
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
        '📅 *Status Hari Ini*',
        '─────────────────────',
        `👤 Nama: *${name}*`,
        `📆 Tanggal: ${date}`,
        `🏖 Hari libur: *${holiday.name}*`,
        '',
        '_Reminder dilewati pada hari libur._',
      ].join('\n'),
    );
    return;
  }

  if (leave.length > 0) {
    await msg.reply(
      [
        '📅 *Status Hari Ini*',
        '─────────────────────',
        `👤 Nama: *${name}*`,
        `📆 Tanggal: ${date}`,
        `📝 Izin/Cuti: *${leave[0].reason}*`,
        '',
        '_Reminder dinonaktifkan selama periode izin disetujui._',
      ].join('\n'),
    );
    return;
  }

  await msg.reply(
    [
      '📅 *Status Hari Ini*',
      '─────────────────────',
      `👤 Nama: *${name}*`,
      `📆 Tanggal: ${date}`,
      `🕐 Waktu: ${getCurrentTime()}`,
      '',
      ...completionRows.map(({ definition, completion }) =>
        completion
          ? `✅ ${definition.title}: sudah _(${completion.confirmedAt})_`
          : `⏳ ${definition.title}: belum`,
      ),
    ].join('\n'),
  );
}

async function cmdWaktu(msg: IncomingMessage): Promise<void> {
  await msg.reply(
    `🕐 *Waktu sistem:* ${getCurrentDate()} ${getCurrentTime()} WITA`,
  );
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
      '🗓 *Jadwal Reminder*',
      '─────────────────────',
      ...reminderLines,
      '',
        `_Maks pengingat susulan: ${user.maxFollowups ?? 1}×_`,
    ].join('\n'),
  );
}

function isValidTime(value: string): boolean {
  if (!/^\d{2}:\d{2}$/.test(value)) return false;
  const [h, m] = value.split(':').map(Number);
  return h >= 0 && h <= 23 && m >= 0 && m <= 59;
}

async function cmdHari(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    const user = await db.getUser(phone);
    const raw = user?.hariKerja ?? JSON.stringify(defaults.HARI_KERJA);
    let days: number[] = [...defaults.HARI_KERJA];
    try {
      days = JSON.parse(raw) as number[];
    } catch {
      // keep default
    }
    await msg.reply(
      `Hari kerja aktif: ${days.map((d) => defaults.HARI_NAMES[d]).join(', ')}`,
    );
    return;
  }

  const csv = parts[1].split(',').map((v) => Number.parseInt(v, 10));
  const valid =
    csv.length > 0 && csv.every((v) => Number.isInteger(v) && v >= 1 && v <= 7);
  if (!valid) {
    await msg.reply(
      'Format #hari tidak valid. Gunakan angka 1..7, contoh: #hari 1,2,3,4,5',
    );
    return;
  }
  const jsDays = csv.map((v) => (v === 7 ? 0 : v));
  await db.updateUserSetting(phone, 'hariKerja', JSON.stringify(jsDays));
  await msg.reply(
    `Hari kerja diperbarui: ${jsDays.map((d) => defaults.HARI_NAMES[d]).join(', ')}`,
  );
}

async function cmdMaxPengingat(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    const user = await db.getUser(phone);
    await msg.reply(
      `🔔 *Max pengingat susulan saat ini:* ${user?.maxFollowups ?? 1}×`,
    );
    return;
  }
  const value = parts[1]?.toLowerCase();
  if (value === 'reset' || value === 'default') {
    await db.updateUserSetting(phone, 'maxFollowups', 1);
    await msg.reply('✅ Max pengingat susulan direset ke default *(1×)*.');
    return;
  }
  const count = Number.parseInt(value, 10);
  if (Number.isNaN(count) || count < 1 || count > 10) {
    await msg.reply('❌ Nilai maxpengingat harus 1–10 atau *reset*.');
    return;
  }
  await db.updateUserSetting(phone, 'maxFollowups', count);
  await msg.reply(`✅ Max pengingat susulan diatur ke *${count}×*.`);
}

async function cmdNama(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const nameInput = body.slice('#nama'.length).trim();
  if (!nameInput) {
    const user = await db.getUser(phone);
    await msg.reply(`👤 *Nama saat ini:* ${user?.name ?? '-'}`);
    return;
  }
  if (nameInput.length < 2) {
    await msg.reply('❌ Nama minimal 2 karakter.');
    return;
  }
  const user = await db.getUser(phone);
  if (!user) {
    await msg.reply('❌ User belum terdaftar.');
    return;
  }
  if (user.menaraPegawaiId) {
    await msg.reply(
      '❌ Nama Anda dikelola oleh *Menara* dan tidak dapat diubah melalui WhatsApp. Silakan perbarui data Anda di Menara.',
    );
    return;
  }
  await db.upsertUser(phone, nameInput, user.role);
  await msg.reply(`✅ Nama berhasil diubah menjadi *${nameInput}*. `);
}

async function cmdPause(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const args = body.slice('#pause'.length).trim();
  await cmdCuti(msg, phone, args ? `#cuti ${args}` : '#cuti', { fromPause: true });
}

async function cmdAktif(msg: IncomingMessage, phone: string): Promise<void> {
  const today = getCurrentDate();
  const cancelled = await db.cancelActiveMutesBySource(phone, 'self_service', today);
  if (cancelled > 0) {
    await msg.reply(
      '▶️ *Mute window diakhiri.* Reminder Anda aktif kembali seperti biasa.',
    );
    return;
  }
  const menaraMutes = await db.getActiveMutesBySource(phone, 'menara_sync', today);
  if (menaraMutes.length > 0) {
    await msg.reply(
      `ℹ️ Mute Anda saat ini disinkronkan dari *Menara* (${menaraMutes[0].reason}). Reminder akan aktif kembali otomatis setelah status Menara Anda kembali *AKTIF*.`,
    );
    return;
  }
  await msg.reply(
    '▶️ *Reminder Anda sudah aktif.* Tidak ada mute window mandiri yang sedang berjalan.',
  );
}

async function cmdRiwayat(msg: IncomingMessage, phone: string): Promise<void> {
  const rows = await db.getReminderHistory(phone, 14);
  if (rows.length === 0) {
    await msg.reply('Belum ada riwayat penyelesaian reminder.');
    return;
  }
  const definitions = await db.listReminderDefinitions(true);
  const titleById = new Map(definitions.map((item) => [item.id, item.title]));
  const lines = ['📜 *Riwayat Reminder (14 hari)*', '─────────────────────'];
  rows.forEach((row, idx) => {
    lines.push(
        `${idx + 1}. ✅ ${row.date} · *${titleById.get(row.reminderId) ?? row.reminderId}* · _${row.confirmedAt}_ (${row.method})`,
    );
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
    '📋 *Permintaan Izin Baru*',
    '─────────────────────',
    `👤 User: *${name}* (${userPhone})`,
    `📆 Periode: *${startDate}* s/d *${endDate}*`,
    `📝 Alasan: ${reason}`,
    '',
    `✅ Setujui: \`leave_ok_${leaveId}\``,
    `❌ Tolak: \`leave_no_${leaveId}\``,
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
    if (!(await db.decidePendingLeave(leaveId, 'rejected'))) {
      await msg.reply('Permintaan izin tidak ditemukan atau sudah diproses.');
      return;
    }
    await auditWhatsappAdmin(adminPhone, 'wa_leave_reject', 'leave', String(leaveId));
    await baileysMessaging.sendText(
      row.phone,
      `❌ *Izin ditolak* oleh admin.\n📆 Periode: ${row.startDate} s/d ${row.endDate}`,
    );
    await msg.reply('✅ Permintaan izin berhasil *ditolak*.');
    return;
  }
  if (!(await db.decidePendingLeave(leaveId, 'approved'))) {
    await msg.reply('Permintaan izin tidak ditemukan atau sudah diproses.');
    return;
  }
  await auditWhatsappAdmin(adminPhone, 'wa_leave_approve', 'leave', String(leaveId));
  await stopFollowups('on_leave', { phone: row.phone, from: row.startDate, to: row.endDate });
  await baileysMessaging.sendText(
    row.phone,
    `✅ *Izin disetujui* oleh admin.\n📆 Periode: *${row.startDate}* s/d *${row.endDate}*\n_Reminder dinonaktifkan selama periode izin._`,
  );
  await msg.reply('✅ Permintaan izin berhasil *disetujui*.');
}

async function cmdCuti(
  msg: IncomingMessage,
  phone: string,
  body: string,
  opts: { fromPause?: boolean } = {},
): Promise<void> {
  const argsText = body.replace(/^#\S+/, '').trim();
  const today = getCurrentDate();

  if (argsText.toLowerCase().startsWith('batal')) {
    await cmdAktif(msg, phone);
    return;
  }

  let approvalPolicy: 'auto_approve' | 'admin_approval' = 'auto_approve';
  let maxDays = 14;
  try {
    const ops = await operationalSettings.getAll();
    approvalPolicy = ops['schedules.muteApprovalPolicy'];
    maxDays = ops['schedules.maxSelfServiceMuteDays'];
  } catch {
    // Fall back to defaults if operational settings store is temporarily unavailable.
  }

  const parsed = parseMuteArgs(argsText, today, maxDays);
  if (!parsed.ok) {
    if (parsed.error === 'exceeds_max_days') {
      await msg.reply(
        `❌ Durasi mute mandiri maksimal *${parsed.maxDays} hari* (permintaan Anda: ${parsed.days} hari). Hubungi admin untuk durasi lebih lama.`,
      );
      return;
    }
    if (parsed.error === 'past_date') {
      await msg.reply(`❌ Tanggal selesai tidak boleh sebelum hari ini (${today}).`);
      return;
    }
    if (parsed.error === 'invalid_range') {
      await msg.reply('❌ Tanggal akhir tidak boleh sebelum tanggal mulai.');
      return;
    }
    await msg.reply(
      '❌ Format tidak valid. Contoh: *#cuti* (hari ini), *#cuti 3h*, *#cuti jumat*, *#cuti 24-12*, atau *#cuti 2026-12-24 Sakit*.',
    );
    return;
  }

  // Immediately terminate any active Follow-ups for today (and the requested window).
  await stopFollowups('on_leave', { phone, from: today, to: today });
  if (parsed.endDate > today || parsed.startDate !== today) {
    await stopFollowups('on_leave', { phone, from: parsed.startDate, to: parsed.endDate });
  }

  const pauseNote = opts.fromPause
    ? '_Perintah #pause permanen kini digantikan #cuti berbatas waktu._\n'
    : '';

  if (!parsed.explicit) {
    const activeToday = await db.getActiveLeaves(phone, today);
    if (activeToday.length > 0) {
      const existing = activeToday[0]!;
      await msg.reply(
        [
          `${pauseNote}🔇 *Reminder Anda sudah di-mute* hingga *${existing.endDate}* (${existing.reason}).`,
          'Perpanjang: `#cuti 3h` · `#cuti jumat` · `#cuti 24-12` · `#cuti YYYY-MM-DD` | Aktifkan lebih awal: *#aktif*',
        ].join('\n'),
      );
      return;
    }
  } else {
    // Extending or adjusting an existing self-service mute window replaces the overlapping self-service row.
    await db.cancelOverlappingMutesBySource(
      phone,
      'self_service',
      parsed.startDate,
      parsed.endDate,
    );
  }

  const overlap = await db.findOverlappingLeave(phone, parsed.startDate, parsed.endDate);
  if (overlap) {
    await msg.reply(
      `ℹ️ Sudah ada mute aktif pada periode tersebut (${overlap.startDate} s/d ${overlap.endDate} · ${overlap.reason}).`,
    );
    return;
  }

  if (approvalPolicy === 'admin_approval') {
    const leaveId = await db.addLeaveRequest(
      phone,
      parsed.startDate,
      parsed.endDate,
      parsed.reason,
      'pending',
      'self_service',
    );
    await notifyLeaveRequestAdmins(
      leaveId,
      phone,
      parsed.startDate,
      parsed.endDate,
      parsed.reason,
    );
    await msg.reply(
      [
        `${pauseNote}📋 *Permintaan mute/cuti terkirim ke admin.* Follow-up aktif hari ini telah dihentikan.`,
        `📆 Periode: *${parsed.startDate}* s/d *${parsed.endDate}* (${parsed.days} hari)`,
        `📝 Catatan: ${parsed.reason}`,
        '_Kamu akan diberitahu setelah admin memproses permintaan._',
      ].join('\n'),
    );
    return;
  }

  await db.addLeaveRequest(
    phone,
    parsed.startDate,
    parsed.endDate,
    parsed.reason,
    'approved',
    'self_service',
  );
  const resumeDate = addDaysIso(parsed.endDate, 1);

  if (!parsed.explicit) {
    await msg.reply(
      [
        `${pauseNote}🔇 *Reminder di-mute hari ini* (${today}). Follow-up aktif hari ini dihentikan dan reminder otomatis aktif kembali besok (${resumeDate}).`,
        'Perpanjang: `#cuti 3h` · `#cuti jumat` · `#cuti 24-12` · `#cuti YYYY-MM-DD` | Aktifkan lebih awal: *#aktif*',
      ].join('\n'),
    );
    return;
  }

  await msg.reply(
    [
      `${pauseNote}🔇 *Mute window aktif:* *${parsed.startDate}* s/d *${parsed.endDate}* (${parsed.days} hari · ${parsed.reason}).`,
      `Reminder otomatis aktif kembali pada *${resumeDate}*. Ketik *#aktif* untuk mengaktifkan lebih awal.`,
    ].join('\n'),
  );
}

async function cmdUsers(msg: IncomingMessage): Promise<void> {
  const users = await db.getAllUsers();
  if (users.length === 0) {
    await msg.reply('Belum ada user terdaftar.');
    return;
  }
  const lines = [`👥 *Daftar User (${users.length})*`, '─────────────────────'];
  users.slice(0, 50).forEach((user, idx) => {
  const status = user.isActive ? '🟢' : '🔴';
    const role = user.role === 'admin' ? ' 👑' : '';
    lines.push(
      `${idx + 1}. ${status} *${user.name}*${role}\n    _${user.phone}_`,
    );
  });
  await msg.reply(lines.join('\n'));
}

async function cmdAddUser(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 3) {
    await msg.reply('Format: #adduser 628xxxx Nama Lengkap');
    return;
  }
  const phone = normalizeUserPhone(parts[1]);
  if (!phone) {
    await msg.reply('Nomor tidak valid. Gunakan format 62xxxx');
    return;
  }
  const name = parts.slice(2).join(' ');
  const existing = await db.getUser(phone);
  if (existing?.menaraPegawaiId && existing.name !== name) {
    await msg.reply(
      '❌ Pengguna ini dikelola oleh *Menara*. Nama tidak dapat diubah melalui WhatsApp.',
    );
    return;
  }
  await db.upsertUserKeepRole(phone, name);
  await auditWhatsappAdmin(senderPhone, 'wa_user_upsert', 'user', phone);
  await msg.reply(
    `✅ User *${name}* (${phone}) berhasil ditambahkan/diperbarui.`,
  );
}

async function cmdRemoveUser(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    await msg.reply('Format: #removeuser 628xxxx');
    return;
  }
  const phone = normalizeUserPhone(parts[1]) ?? parts[1].replace(/^\+/, '');
  const user = await db.getUser(phone);
  if (!user) {
    await msg.reply('User tidak ditemukan.');
    return;
  }
  if (user.role === 'admin') {
    await msg.reply('User admin tidak dapat dihapus via command ini.');
    return;
  }
  if (user.menaraPegawaiId) {
    await msg.reply(
      '❌ Pengguna yang terhubung dengan *Menara* tidak dapat dihapus permanen agar riwayat pengiriman tetap terjaga. Nonaktifkan melalui dashboard (isActive = false).',
    );
    return;
  }
  await db.removeUser(phone);
  await auditWhatsappAdmin(senderPhone, 'wa_user_remove', 'user', phone);
  await msg.reply(`🗑 User *${user.name}* (${phone}) berhasil dihapus.`);
}

async function cmdBroadcast(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
): Promise<void> {
  const text = body.slice('#broadcast'.length).trim();
  if (!text) {
    await msg.reply('Format: #broadcast <pesan>');
    return;
  }

  const allUsers = await db.getAllActiveUsers();

  let maxRecipients = env.BLAST_MAX_RECIPIENTS;
  let skipColdContacts = env.BLAST_SKIP_COLD_CONTACTS;
  try {
    const ops = await operationalSettings.getAll();
    maxRecipients = ops['antiBan.blastMaxRecipients'];
    skipColdContacts = ops['antiBan.blastSkipColdContacts'];
  } catch {
    // Fall back to environment defaults if settings store is temporarily unavailable.
  }

  // Anti-ban filtering (exclusion, cap, 463/cold skips) lives in the service;
  // enqueueing and replies stay here.
  const selection = await selectBlastRecipients({
    allPhones: allUsers.map((u) => u.phone),
    senderPhone,
    botPhone: defaults.BOT_PHONE,
    maxRecipients,
    skipColdContacts,
    getPhonesWithInteraction: (phones) => db.getPhonesWithInteraction(phones),
  });
  const { validPhones, candidatesCount } = selection;

  if (candidatesCount === 0) {
    await msg.reply('📢 Tidak ada penerima broadcast.');
    return;
  }

  if (validPhones.length === 0) {
    await msg.reply(
      '📢 Semua penerima dilewati (terblokir 463 atau kontak dingin). Blast dibatalkan.',
    );
    return;
  }

  // Enqueue each recipient as a persistent, retryable, throttled notification job.
  // The queue worker handles per-phone throttling, reachout-block checks, and retries.
  const { enqueued } = await enqueueBroadcast({
    phones: validPhones,
    message: `📢 *[BROADCAST]*\n\n${text}`,
  });
  metrics.blastTotal.inc({ result: 'queued' }, enqueued);
  await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, { enqueued });

  const parts = [
    `📢 *Broadcast diantrikan.*`,
    `• 📨 Diantrikan: *${enqueued}*`,
  ];
  if (selection.skippedBlocked > 0)
    parts.push(`• 🚫 Dilewati (terblokir 463): *${selection.skippedBlocked}*`);
  if (selection.skippedCold > 0)
    parts.push(`• ❄️ Dilewati (kontak dingin): *${selection.skippedCold}*`);
  if (selection.truncated) {
    parts.push(
      `• ✂️ Terpotong dari *${candidatesCount}* (batas ${maxRecipients})`,
    );
  }
  await msg.reply(parts.join('\n'));
}

async function cmdSetDefault(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 3) {
    const pagi = await db.getDefaultReminderPagi();
    const sore = await db.getDefaultReminderSore();
    await msg.reply(
      [
        '⏰ *Waktu Default Reminder*',
        `• 🌅 Pagi: *${pagi}*`,
        `• 🌇 Sore: *${sore}*`,
        '',
        '_Format: #setdefault <pagi|sore> <HH:MM>_',
      ].join('\n'),
    );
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
  await auditWhatsappAdmin(senderPhone, 'wa_set_default', 'settings', null, { type, value });
  await msg.reply(
    `✅ Default *${type}* diubah: ${result.oldDefault} → *${result.newDefault}*`,
  );
}

async function cmdLibur(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
): Promise<void> {
  const text = body.slice('#libur'.length).trim();
  if (!text) {
    const holidays = await db.getUpcomingHolidays(10);
    if (holidays.length === 0) {
      await msg.reply('Belum ada hari libur tercatat.');
      return;
    }
    const lines = ['🏖 *Hari Libur Mendatang*', '─────────────────────'];
    holidays.forEach((holiday) => {
      lines.push(`• *${holiday.date}* — ${holiday.name}`);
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
  await auditWhatsappAdmin(senderPhone, 'wa_holiday', 'holiday', date);
  await msg.reply(`✅ Hari libur ditambahkan: *${date}* — ${name}`);
}

async function cmdSyncHoliday(
  msg: IncomingMessage,
  senderPhone: string,
): Promise<void> {
  await msg.reply('🔄 *Sinkronisasi hari libur nasional dimulai...*');
  try {
    const { syncNationalHolidays } =
      await import('../../services/holiday-sync.service');
    const result = await syncNationalHolidays();
    await auditWhatsappAdmin(senderPhone, 'wa_holiday_sync', 'holiday', null, {
      ok: result.ok,
      count: result.count,
    });
    const statusIcon = result.ok ? '✅' : result.committed ? '⚠️' : '❌';
    const statusText = result.ok
      ? 'Sinkronisasi sukses.'
      : result.committed
        ? 'Sinkronisasi sebagian.'
        : 'Sinkronisasi gagal (data lama dipertahankan).';
    const lines = [
      `${statusIcon} *${statusText}*`,
      `• Tahun: ${result.years.join(', ')}`,
      `• Jumlah hari libur: *${result.count}*`,
      `• Durasi: ${result.durationMs} ms`,
    ];
    if (result.errors.length > 0) {
      lines.push('• Error:');
      for (const e of result.errors) lines.push(`  ⚠️ ${e.year}: ${e.message}`);
    }
    await msg.reply(lines.join('\n'));
  } catch (error) {
    logger.error({ error }, 'Manual holiday sync failed');
    await msg.reply(
      `❌ *Sinkronisasi error:* ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function cmdStatusPegawai(msg: IncomingMessage): Promise<void> {
  const users = await db.getAllUsers();
  const date = getCurrentDate();
  const stats = await db.getUserStatsForDate(date);
  await msg.reply(
    [
      `📊 *Status Pegawai — ${date}*`,
      '─────────────────────',
      `👥 Total user: *${users.length}*`,
      ...stats.completionSummary.map(
        (item) => `✅ ${item.title}: *${item.count}*`,
      ),
    ].join('\n'),
  );
}

async function cmdTest(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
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
  const max = reminder.maxFollowups ?? user?.maxFollowups ?? 1;
  const deliveryId = await dispatchInitial({
    mode: 'adhoc',
    phone,
    reminderId: reminder.id,
    name,
    maxFollowups: max,
    date: getCurrentDate(),
  });
  if (deliveryId) {
    await msg.reply(`Reminder test ${reminder.title} masuk antrean kirim.`);
  } else {
    await msg.reply('Gagal mengantrekan reminder test. Coba lagi beberapa saat.');
  }
}

function parseReminderDays(daysRaw: string): number[] | null {
  const parsed = daysRaw
    .split(',')
    .map((item) => Number.parseInt(item.trim(), 10));
  if (
    parsed.length === 0 ||
    parsed.some((day) => Number.isNaN(day) || day < 0 || day > 6)
  ) {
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
  const lines = ['📋 *Daftar Reminder*', '─────────────────────'];
  reminders.forEach((reminder) => {
    let daysLabel = reminder.days;
    try {
      const days = JSON.parse(reminder.days) as number[];
      daysLabel = days.map((day) => defaults.HARI_NAMES[day]).join(', ');
    } catch {
      // keep raw label
    }
  const status = reminder.isActive ? '🟢' : '🔴';
    lines.push(
      `${status} *${reminder.title}* · \`${reminder.id}\`\n   ⏰ ${reminder.time} · 📅 ${daysLabel}`,
    );
  });
  await msg.reply(lines.join('\n'));
}

async function cmdReminderAdd(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
): Promise<void> {
  const text = body.slice('#reminderadd'.length).trim();
  const parts = text.split('|').map((item) => item.trim());
  if (parts.length < 5) {
    await msg.reply(
      'Format: #reminderadd id|judul|HH:MM|1,2,3,4,5|template pesan',
    );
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
    messageTemplate: template,
    target: 'all_active',
    maxFollowups: 1,
    isActive: true,
  });
  await auditWhatsappAdmin(senderPhone, 'wa_reminder_create', 'reminder', id);
  await msg.reply(`Reminder ${id} berhasil ditambahkan.`);
}

async function cmdReminderEdit(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
): Promise<void> {
  const text = body.slice('#reminderedit'.length).trim();
  const parts = text.split('|').map((item) => item.trim());
  if (parts.length < 5) {
    await msg.reply(
      'Format: #reminderedit id|judul|HH:MM|1,2,3,4,5|template pesan',
    );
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
    messageTemplate: templateParts.join('|'),
  });
  await auditWhatsappAdmin(senderPhone, 'wa_reminder_update', 'reminder', id);
  await msg.reply(`Reminder ${id} berhasil diperbarui.`);
}

async function cmdReminderToggle(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
  isActive: boolean,
): Promise<void> {
  const parts = body.split(/\s+/);
  if (parts.length < 2) {
    await msg.reply(
      `Format: ${isActive ? '#reminderon' : '#reminderoff'} <id>`,
    );
    return;
  }
  const ok = await db.setReminderDefinitionActive(parts[1], isActive);
  if (!ok) {
    await msg.reply(`Reminder ${parts[1]} tidak ditemukan.`);
    return;
  }
  await auditWhatsappAdmin(senderPhone, 'wa_reminder_toggle', 'reminder', parts[1], {
    enabled: isActive,
  });
  await msg.reply(
    `Reminder ${parts[1]} ${isActive ? 'diaktifkan' : 'dinonaktifkan'}.`,
  );
}

/**
 * Resolves a non-command inbound reply against today's pending reminders.
 * Priority:
 * 1. Quoted reminder bubble (`msg.quotedMessageId`) matched against pending `waMessageId`
 *    or `ReminderDelivery.waMessageId`.
 * 2. Most recently delivered pending reminder (LIFO).
 * Returns true if the message was handled (confirmed or keyword-mismatch hint sent).
 */
async function handleNaturalAcknowledgement(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<boolean> {
  const currentDate = getCurrentDate();
  const pendings = await db.listPendingReminders(phone, currentDate);
  if (pendings.length === 0) return false;

  const user = await db.getUser(phone);
  const name = user?.name ?? 'kamu';

  let ops: Partial<ReminderPolicySettings> = {};
  try {
    ops = await operationalSettings.getAll();
  } catch {
    // Fall back to defaults.
  }

  const defList = await db.listReminderDefinitionsByIds(pendings.map((p) => p.reminderId));
  const defById = new Map(defList.map((d) => [d.id, d]));

  const activePendings = pendings
    .map((p) => {
      const def = defById.get(p.reminderId);
      const policy = def ? resolveEffectiveReminderPolicy(def, ops) : null;
      return {
        pending: p,
        def,
        policy,
        title: def?.title ?? p.reminderId,
      };
    })
    .filter((entry) => (entry.policy?.ackMode ?? 'any_reply') !== 'none');

  if (activePendings.length === 0) return false;

  // 1. Check quote-reply priority first.
  const quotedId = msg.quotedMessageId ?? null;
  let quotedEntry = quotedId
    ? activePendings.find((entry) => entry.pending.waMessageId === quotedId)
    : undefined;
  if (quotedId && !quotedEntry) {
    const deliveredReminderId = await db.findReminderIdByWaMessageId(phone, currentDate, quotedId);
    if (deliveredReminderId) {
      quotedEntry = activePendings.find((entry) => entry.pending.reminderId === deliveredReminderId);
    }
  }

  let matchedEntry: (typeof activePendings)[number] | undefined;
  if (quotedEntry) {
    const mode = quotedEntry.policy?.ackMode ?? 'any_reply';
    const keywords = quotedEntry.policy?.ackKeywords ?? [];
    if (!matchesAcknowledgement(body, mode, keywords)) {
      if (mode === 'keyword') {
        await msg.reply(
          `ℹ️ Untuk mengonfirmasi *${quotedEntry.title}*, balas dengan salah satu kata kunci: ${keywords.map((k) => `*${k}*`).join(', ')}.`,
        );
        return true;
      }
      return false;
    }
    matchedEntry = quotedEntry;
  } else {
    // 2. LIFO fallback: check most recently delivered pending reminder first.
    matchedEntry = activePendings.find((entry) => {
      const mode = entry.policy?.ackMode ?? 'any_reply';
      const keywords = entry.policy?.ackKeywords ?? [];
      return matchesAcknowledgement(body, mode, keywords);
    });
    if (!matchedEntry) {
      const top = activePendings[0]!;
      if (top.policy?.ackMode === 'keyword') {
        const keywords = top.policy.ackKeywords;
        await msg.reply(
          `ℹ️ Untuk mengonfirmasi *${top.title}*, balas dengan salah satu kata kunci: ${keywords.map((k) => `*${k}*`).join(', ')}.`,
        );
        return true;
      }
      return false;
    }
  }

  const targetId = matchedEntry.pending.reminderId;
  const reminderLabel = matchedEntry.title;
  const existing = await db.getReminderCompletion(phone, targetId, currentDate);
  if (existing) {
    await db.clearPendingReminderContext(phone, targetId, currentDate);
    await msg.reply(
      renderReminderTemplate(defaults.MESSAGES.ALREADY_CONFIRMED, {
        title: reminderLabel,
        name,
        time: existing.confirmedAt,
      }),
    );
  } else {
    const confirmed = await db.confirmReminderCompletion(
      phone,
      targetId,
      'manual',
      currentDate,
      getCurrentTime(),
    );
    await db.clearPendingReminderContext(phone, targetId, currentDate);
    await stopFollowups('replied', { phone, date: currentDate, reminderId: targetId });
    const confirmedTemplate =
      matchedEntry.policy?.confirmedTemplate
      ?? ops['schedules.defaultConfirmedTemplate']
      ?? defaults.MESSAGES.CONFIRMED;
    await msg.reply(
      renderReminderTemplate(confirmedTemplate, {
        title: reminderLabel,
        name,
        time: confirmed.confirmedAt,
      }),
    );
  }

  const remaining = activePendings.filter((entry) => entry.pending.reminderId !== targetId);
  if (remaining.length > 0) {
    const list = remaining.map((entry) => `• ${entry.title}`).join('\n');
    await msg.reply(
      `📋 Masih ada ${remaining.length} pengingat menunggu konfirmasi:\n${list}\n\nBalas pesan ini lagi atau kutip (reply) pesan pengingat tertentu untuk konfirmasi berikutnya.`,
    );
  }
  return true;
}

export async function setPendingReminder(
  phone: string,
  reminderId: string,
  waMessageId?: string | null,
): Promise<void> {
  await db.setPendingReminderContext(phone, reminderId, getCurrentDate(), waMessageId);
}

async function handleCommand(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const cmd = body.toLowerCase().split(/\s+/)[0];
  if (
    (ADMIN_COMMANDS as readonly string[]).includes(cmd) &&
    !(await db.isAdmin(phone))
  ) {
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
  if (cmd === '#hari') {
    await cmdHari(msg, phone, body);
    return;
  }
  if (cmd === '#maxpengingat') {
    await cmdMaxPengingat(msg, phone, body);
    return;
  }
  if (cmd === '#cuti' || cmd === '#izin' || cmd === '#jeda') {
    await cmdCuti(msg, phone, body);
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
    await cmdPause(msg, phone, body);
    return;
  }
  if (cmd === '#aktif' || cmd === '#resume' || cmd === '#on') {
    await cmdAktif(msg, phone);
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
    await cmdAddUser(msg, phone, body);
    return;
  }
  if (cmd === '#removeuser') {
    await cmdRemoveUser(msg, phone, body);
    return;
  }
  if (cmd === '#broadcast') {
    await cmdBroadcast(msg, phone, body);
    return;
  }
  if (cmd === '#setdefault') {
    await cmdSetDefault(msg, phone, body);
    return;
  }
  if (cmd === '#libur') {
    await cmdLibur(msg, phone, body);
    return;
  }
  if (cmd === '#syncholiday') {
    await cmdSyncHoliday(msg, phone);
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
    await cmdReminderAdd(msg, phone, body);
    return;
  }
  if (cmd === '#reminderedit') {
    await cmdReminderEdit(msg, phone, body);
    return;
  }
  if (cmd === '#reminderon') {
    await cmdReminderToggle(msg, phone, body, true);
    return;
  }
  if (cmd === '#reminderoff') {
    await cmdReminderToggle(msg, phone, body, false);
    return;
  }
  if (cmd === '#remindertest') {
    await cmdTest(msg, phone, body.replace('#remindertest', '#test'));
    return;
  }
  if (cmd === defaults.WEEKLY_RECAP_CMD) {
    await msg.reply(
      'Fitur rekap mingguan akan diimplementasikan pada tahap scheduler report.',
    );
    return;
  }
  await msg.reply(
    'Perintah belum tersedia. Ketik #help untuk melihat daftar perintah.',
  );
}

export async function handleMessage(msg: IncomingMessage): Promise<void> {
  if (msg.from.endsWith('@g.us')) return;
  if (msg.from === 'status@broadcast') return;

  const body = extractBody(msg);
  const resolvedPhone = await resolvePhone(msg);
  const interactive = getInteractivePayload(msg);
  const correlationId = msg.id || `${resolvedPhone}-${Date.now()}`;

  const phone = resolvedPhone;

  logger.info(
    redactInboundMessageLog(correlationId, msg.from, resolvedPhone, phone, body, interactive !== null),
    '[Handler] Message received',
  );

  if (!isLikelyPhone(phone)) {
    logger.warn(
      { correlationId, from: msg.from },
      '[Handler] Ignoring message: unresolved phone identity',
    );
    return;
  }

  // User sent an inbound message → they are reachable; lift any reach-out suppression.
  clearReachOut(phone).catch((e: unknown) => {
    logger.warn({ e, phone }, '[Handler] clearReachOut failed');
  });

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
      await msg.reply(
        defaults.MESSAGES.RATE_LIMIT_EXCEEDED.replace(
          '{seconds}',
          String(limit.resetIn),
        ),
      );
      return;
    }
  }

  const flow = await db.getFlowState(phone);
  if (flow?.kind === 'registration') {
    await handleRegistration(msg, phone, body);
    return;
  }

  const user = await db.getUser(phone);
  const leaveActionMatch = /^(leave_ok|leave_no)_(\d+)$/.exec(
    interactive ?? body,
  );
  if (leaveActionMatch) {
    const action = leaveActionMatch[1] as 'leave_ok' | 'leave_no';
    const leaveId = Number.parseInt(leaveActionMatch[2], 10);
    await handleLeaveApproval(msg, phone, action, leaveId);
    return;
  }

  if (!user) {
    let menaraAuthorityActive = false;
    if (isMenaraSyncConfigured()) {
      try {
        menaraAuthorityActive = await operationalSettings.get('externalSync.menaraAuthorityEnabled');
      } catch {
        menaraAuthorityActive = true;
      }
    }
    if (menaraAuthorityActive) {
      const shouldReply = await tryAcquireUnknownSenderReplyCooldown(phone);
      if (shouldReply) {
        await msg.reply(
          'Nomor WhatsApp Anda belum terdaftar di sistem. Silakan daftarkan atau perbarui nomor WhatsApp Anda melalui aplikasi *Menara* terlebih dahulu.',
        );
      }
      return;
    }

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

  if (user.contactTrust === 'cold') {
    const promoted = await db.promoteUserToVerified(phone);
    await clearReachOut(phone).catch((e: unknown) => {
      logger.warn({ e, phone }, '[Handler] clearReachOut on cold promotion failed');
    });
    if (promoted) {
      let displayName = 'BPS Reminder Bot';
      let org = 'Badan Pusat Statistik';
      try {
        const ops = await operationalSettings.getAll();
        displayName = ops['trustGate.vcardDisplayName'];
        org = ops['trustGate.vcardOrg'];
      } catch {
        // Use fallback vCard labels if settings store is temporarily unavailable.
      }
      const vcard = buildBotVcard({ displayName, org });
      await msg.reply(
        `✅ *Kontak Anda kini aktif & terverifikasi!*\n\nHalo *${user.name}*, nomor WhatsApp Anda telah terverifikasi untuk menerima pengingat. Simpan kartu kontak resmi bot di bawah ini agar pengingat berjalan lancar.\n\nKetik *#help* untuk melihat panduan perintah.`,
      );
      await wa.sendMessage(phone, vcard.messageContent).catch((e: unknown) => {
        logger.warn({ e, phone }, '[Handler] Failed to send official vCard on activation');
      });
      if (!body.startsWith('#')) {
        const handled = await handleNaturalAcknowledgement(msg, phone, body);
        if (handled) return;
        return;
      }
    }
  }

  if (body.startsWith('#')) {
    await handleCommand(msg, phone, body);
    return;
  }

  if (body.length > 0) {
    const handled = await handleNaturalAcknowledgement(msg, phone, body);
    if (handled) return;
    await msg.reply('Ketik #help untuk melihat panduan perintah.');
  }
}
