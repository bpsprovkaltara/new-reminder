import { createHash, randomBytes } from 'node:crypto';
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
  isReachOutBlocked,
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
  buildPersonalReminderTemplate,
  buildPersonalReminderTitle,
  formatPersonalScheduleLabel,
  normalizeHHMM,
  parsePersonalReminderShortcut,
  parsePersonalScheduleStep,
} from '../../services/personal-reminder.service';
import {
  matchesAcknowledgement,
  renderReminderTemplate,
  resolveEffectiveReminderPolicy,
  type ReminderPolicySettings,
} from '../../services/reminder-schedule.service';
import { buildBotVcard } from '../../services/vcard.service';
import { DEFAULT_BOT_ID } from '../../services/whatsapp-bot.service';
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
  botId?: string,
): Promise<boolean> {
  if (/^leave_(ok|no)_\d+$/.test(body)) return true;
  const pendings = await db.listPendingReminders(phone, getCurrentDate(), botId);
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
  await db.promoteUserToVerified(phone, msg.botId ?? DEFAULT_BOT_ID);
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
    '1️⃣ *Konfirmasi Pengingat*',
    '• Balas pesan pengingat dengan teks/emoji apa saja (mis. *siap*, *sudah*, *ok*, 👍) atau kutip (reply) pesan tertentu untuk konfirmasi.',
    '',
    '2️⃣ *Mute Window (`#cuti` / `#aktif`)*',
    '• *#cuti* [durasi|hari|tanggal] — mute reminder (alias: *#izin*, *#jeda*)',
    '• *#aktif* — akhiri mute lebih awal & aktifkan kembali pengingat pribadi yang dijeda',
    '',
    '3️⃣ *Pengingat Pribadi (`#ingatkan` / `#ingatanku` / `#hapus`)*',
    '• *#ingatkan* — buat pengingat pribadi (interaktif atau satu baris, mis. `#ingatkan 14:30 Kirim laporan`)',
    '• *#ingatanku* — lihat daftar pengingat pribadi aktif & dijeda (atau `#ingatanku aktif <no>`)',
    '• *#hapus* <nomor|id> — hapus pengingat pribadi Anda',
    '',
    '4️⃣ *Jadwal & Bantuan (`#jadwal` / `#help`)*',
    '• *#jadwal* — lihat jadwal reminder Anda',
    '• *#help* — tampilkan panduan ini',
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
  const definitions = (await db.listReminderDefinitions(false)).filter(
    (def) => def.scope !== 'personal' || def.ownerPhone === phone,
  );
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
  const reminders = (await db.listReminderDefinitions(false)).filter(
    (def) => def.scope !== 'personal' || def.ownerPhone === phone,
  );
  const reminderLines = reminders.map((reminder) => {
    const label =
      reminder.scope === 'personal'
        ? `📌 ${reminder.title} (${formatPersonalScheduleLabel(reminder)})`
        : `${reminder.title}`;
    if (reminder.scope === 'personal') {
      return `- ${label}: ${reminder.time}`;
    }
    let days: number[] = [];
    try {
      days = JSON.parse(reminder.days) as number[];
    } catch {
      days = [...defaults.HARI_KERJA];
    }
    return `- ${label}: ${reminder.time} (${days.map((d) => defaults.HARI_NAMES[d]).join(', ')})`;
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

async function getPersonalReminderSettings(): Promise<{
  enabled: boolean;
  maxActivePerUser: number;
  maxFollowups: number;
  unansweredAutoPauseThreshold: number;
}> {
  try {
    const ops = await operationalSettings.getAll();
    return {
      enabled: ops['personalReminders.enabled'],
      maxActivePerUser: ops['personalReminders.maxActivePerUser'],
      maxFollowups: ops['personalReminders.maxFollowups'],
      unansweredAutoPauseThreshold: ops['personalReminders.unansweredAutoPauseThreshold'],
    };
  } catch {
    return {
      enabled: true,
      maxActivePerUser: 5,
      maxFollowups: 2,
      unansweredAutoPauseThreshold: 3,
    };
  }
}

type PersonalBotOption = {
  id: string;
  name: string;
  phone: string | null;
  connected: boolean;
};

type PersonalReminderDraft = {
  step: 'message' | 'schedule' | 'time' | 'confirm_bot' | 'select_bot';
  originBotId: string;
  message?: string;
  scheduleType?: 'once' | 'weekly' | 'monthly';
  onceDate?: string | null;
  days?: number[];
  monthlyDayRule?: string | null;
  time?: string;
  options?: Array<{ id: string; name: string; phone: string | null }>;
};

function readPersonalDraftForBot(
  flow: db.FlowStateRecord | null,
  botId: string,
): PersonalReminderDraft | null {
  if (!flow || !flow.data || typeof flow.data !== 'object') {
    return null;
  }
  const raw = flow.data as Record<string, unknown>;
  if (raw.draftsByKind && typeof raw.draftsByKind === 'object' && !Array.isArray(raw.draftsByKind)) {
    const kindMap = (raw.draftsByKind as Record<string, unknown>).personal_reminder;
    if (kindMap && typeof kindMap === 'object' && !Array.isArray(kindMap)) {
      const entry = (kindMap as Record<string, unknown>)[botId];
      return entry && typeof entry === 'object' ? (entry as PersonalReminderDraft) : null;
    }
    return null;
  }
  if (flow.kind !== 'personal_reminder') return null;
  if (raw.drafts && typeof raw.drafts === 'object' && !Array.isArray(raw.drafts)) {
    const entry = (raw.drafts as Record<string, unknown>)[botId];
    return entry && typeof entry === 'object' ? (entry as PersonalReminderDraft) : null;
  }
  if ('step' in raw) {
    const legacyBotId = typeof raw.originBotId === 'string' ? raw.originBotId : DEFAULT_BOT_ID;
    if (legacyBotId === botId) return raw as unknown as PersonalReminderDraft;
  }
  return null;
}

async function listEligiblePersonalBots(phone: string): Promise<PersonalBotOption[]> {
  const [bots, primaryId] = await Promise.all([
    db.listWhatsappBots().catch(() => []),
    db.getPrimaryWhatsappBotId().catch(() => null),
  ]);
  const activeBots = bots.filter((b) => b.status === 'active');
  const sorted = [...activeBots].sort((a, b) => {
    if (a.id === primaryId) return -1;
    if (b.id === primaryId) return 1;
    return a.name.localeCompare(b.name);
  });

  const eligible: PersonalBotOption[] = [];
  for (const bot of sorted) {
    const verified = await db.isUserVerifiedForBot(phone, bot.id);
    if (!verified) continue;
    eligible.push({
      id: bot.id,
      name: bot.name,
      phone: bot.phone,
      connected: wa.isBotReady(bot.id),
    });
  }
  return eligible;
}

function formatBotChoiceLine(opt: PersonalBotOption, index?: number): string {
  const prefix = index !== undefined ? `${index + 1}. ` : '';
  const phoneLabel = opt.phone ? ` (${opt.phone})` : '';
  const disconnectedLabel = opt.connected ? '' : ' — _Sedang terputus_';
  return `${prefix}*${opt.name}*${phoneLabel}${disconnectedLabel}`;
}

async function replyNoEligiblePersonalBots(msg: IncomingMessage): Promise<void> {
  const bots = await db.listWhatsappBots().catch(() => []);
  const activeBots = bots.filter((b) => b.status === 'active');
  const lines = [
    '🔒 Belum ada bot WhatsApp aktif yang terverifikasi untuk nomor Anda.',
    'Simpan nomor bot dan kirim pesan sapaan (mis. *"Halo"*) terlebih dahulu agar Anda dapat membuat pengingat pribadi.',
  ];
  if (activeBots.length > 0) {
    lines.push('', '*Bot aktif yang tersedia:*');
    for (const bot of activeBots) {
      const link = bot.phone ? ` — https://wa.me/${bot.phone}?text=Halo` : '';
      lines.push(`• *${bot.name}*${bot.phone ? ` (${bot.phone})` : ''}${link}`);
    }
  }
  await msg.reply(lines.join('\n'));
}

async function promptPersonalBotSelection(params: {
  msg: IncomingMessage;
  phone: string;
  originBotId: string;
  message: string;
  scheduleType: 'once' | 'weekly' | 'monthly';
  onceDate: string | null;
  days: number[];
  monthlyDayRule: string | null;
  time: string;
}): Promise<void> {
  const eligible = await listEligiblePersonalBots(params.phone);
  if (eligible.length === 0) {
    await db.updateScopedFlowDraft(params.phone, 'personal_reminder', params.originBotId, null);
    await replyNoEligiblePersonalBots(params.msg);
    return;
  }

  const scheduleLabel = formatPersonalScheduleLabel({
    scheduleType: params.scheduleType,
    onceDate: params.onceDate,
    days: JSON.stringify(params.scheduleType === 'weekly' ? params.days : []),
    monthlyDayRule: params.monthlyDayRule,
  });

  const baseDraft = {
    originBotId: params.originBotId,
    message: params.message,
    scheduleType: params.scheduleType,
    onceDate: params.onceDate,
    days: params.days,
    monthlyDayRule: params.monthlyDayRule,
    time: params.time,
    options: eligible.map((b) => ({ id: b.id, name: b.name, phone: b.phone })),
  };

  if (eligible.length === 1) {
    const only = eligible[0]!;
    await db.updateScopedFlowDraft(params.phone, 'personal_reminder', params.originBotId, {
      ...baseDraft,
      step: 'confirm_bot',
    });
    await params.msg.reply(
      [
        '🤖 *Konfirmasi Pengingat Pribadi*',
        `• 📌 Pesan: *${buildPersonalReminderTitle(params.message)}*`,
        `• 📅 Jadwal: ${scheduleLabel}`,
        `• ⏰ Jam: *${params.time}*`,
        `• 🤖 Bot pengirim: ${formatBotChoiceLine(only)}`,
        '',
        'Balas *ya* untuk menyimpan, atau *batal* untuk membatalkan.',
      ].join('\n'),
    );
    return;
  }

  await db.updateScopedFlowDraft(params.phone, 'personal_reminder', params.originBotId, {
    ...baseDraft,
    step: 'select_bot',
  });
  const optionLines = eligible.map((opt, idx) => formatBotChoiceLine(opt, idx));
  await params.msg.reply(
    [
      '🤖 *Pilih Bot Pengirim Pengingat Pribadi*',
      `• 📌 Pesan: *${buildPersonalReminderTitle(params.message)}*`,
      `• 📅 Jadwal: ${scheduleLabel}`,
      `• ⏰ Jam: *${params.time}*`,
      '',
      ...optionLines,
      '',
      `Balas dengan nomor pilihan (*1*–*${eligible.length}*), atau *batal* untuk membatalkan.`,
    ].join('\n'),
  );
}

async function finalizePersonalReminderFromDraft(params: {
  msg: IncomingMessage;
  phone: string;
  originBotId: string;
  draft: PersonalReminderDraft;
  chosenBotId: string;
  chosenBotName: string;
  chosenBotPhone: string | null;
}): Promise<void> {
  const settings = await getPersonalReminderSettings();
  if (!settings.enabled) {
    await db.updateScopedFlowDraft(params.phone, 'personal_reminder', params.originBotId, null);
    await params.msg.reply('⚠️ Fitur *Pengingat Pribadi* sedang dinonaktifkan oleh administrator.');
    return;
  }

  const scheduleType = params.draft.scheduleType ?? 'once';
  const id = `personal_${params.phone}_${randomBytes(4).toString('hex')}`;
  const message = params.draft.message ?? 'Pengingat';
  const def: db.ReminderDefinition = {
    id,
    scope: 'personal',
    ownerPhone: params.phone,
    title: buildPersonalReminderTitle(message),
    time: params.draft.time ?? '09:00',
    scheduleType,
    onceDate: scheduleType === 'once' ? (params.draft.onceDate ?? getCurrentDate()) : null,
    monthlyDayRule: scheduleType === 'monthly' ? (params.draft.monthlyDayRule ?? null) : null,
    days: JSON.stringify(scheduleType === 'weekly' ? (params.draft.days ?? []) : []),
    messageTemplate: buildPersonalReminderTemplate(message),
    ackMode: 'any_reply',
    target: 'custom',
    maxFollowups: settings.maxFollowups,
    respectHolidays: false,
    respectWorkingDays: false,
    respectMute: scheduleType !== 'once',
    unansweredStreak: 0,
    autoPausedAt: null,
    isActive: true,
    botId: params.chosenBotId,
  };

  const result = await db.createPersonalReminderAtomic({
    reminder: def,
    botId: params.chosenBotId,
    maxActivePerUser: settings.maxActivePerUser,
  });
  await db.updateScopedFlowDraft(params.phone, 'personal_reminder', params.originBotId, null);

  if (!result.ok) {
    if (result.reason === 'quota_full') {
      await params.msg.reply(
        `⚠️ Kuota pengingat pribadi aktif Anda sudah penuh (*${result.activeCount ?? settings.maxActivePerUser}/${settings.maxActivePerUser}*). Hapus salah satu melalui *#ingatanku* dan *#hapus <nomor>* terlebih dahulu.`,
      );
      return;
    }
    if (result.reason === 'bot_unavailable') {
      await params.msg.reply(
        `⚠️ Bot pengirim *${params.chosenBotName}* tidak lagi aktif saat menyimpan. Pengingat tidak disimpan; ulangi *#ingatkan* untuk memilih bot lain.`,
      );
      return;
    }
    await params.msg.reply(
      `🔒 Anda belum terverifikasi pada bot pengirim *${params.chosenBotName}*. Pengingat tidak disimpan.`,
    );
    return;
  }

  const created = result.reminder;
  await params.msg.reply(
    [
      '✅ *Pengingat Pribadi Tersimpan!*',
      `• 📌 Pesan: *${created.title}*`,
      `• 📅 Jadwal: ${formatPersonalScheduleLabel(created)}`,
      `• ⏰ Jam: *${created.time}*`,
      `• 🤖 Pengirim: *${params.chosenBotName}*${params.chosenBotPhone ? ` (${params.chosenBotPhone})` : ''}`,
      `• 🔁 Maks follow-up: ${created.maxFollowups}×`,
      `• 🆔 ID: \`${created.id}\``,
      '',
      'Ketik *#ingatanku* untuk melihat daftar atau *#hapus* untuk menghapus.',
    ].join('\n'),
  );
}

async function handlePersonalReminderFlow(
  msg: IncomingMessage,
  phone: string,
  body: string,
  receivingBotId: string,
  data: PersonalReminderDraft,
): Promise<void> {
  const trimmed = body.trim();
  if (trimmed.toLowerCase() === 'batal' || trimmed.toLowerCase() === '#batal') {
    await db.updateScopedFlowDraft(phone, 'personal_reminder', receivingBotId, null);
    await msg.reply('❌ Pembuatan pengingat pribadi dibatalkan.');
    return;
  }

  const step = data.step ?? 'message';

  if (step === 'message') {
    if (trimmed.startsWith('#') || trimmed.length < 2 || trimmed.length > 500) {
      await msg.reply(
        '❌ Masukkan isi pengingat (2–500 karakter), atau ketik *batal* untuk membatalkan.',
      );
      return;
    }
    await db.updateScopedFlowDraft(phone, 'personal_reminder', receivingBotId, {
      ...data,
      step: 'schedule',
      originBotId: receivingBotId,
      message: trimmed,
    });
    await msg.reply(
      [
        '📅 *Langkah 2/3 — Pilih Jadwal*',
        'Kirim salah satu format berikut (atau ketik *batal*):',
        '• Sekali: `hari ini`, `besok`, `YYYY-MM-DD`, atau `DD-MM`',
        '• Mingguan: `senin,rabu`, `jumat`, `kerja`, atau `harian`',
        '• Bulanan: `bulanan 15`, `bulanan awal`, atau `bulanan akhir`',
      ].join('\n'),
    );
    return;
  }

  if (step === 'schedule') {
    const parsed = parsePersonalScheduleStep(trimmed, getCurrentDate());
    if (!parsed.ok) {
      if (parsed.error === 'past_date') {
        await msg.reply(
          `❌ Tanggal tidak boleh sebelum hari ini (${getCurrentDate()}). Coba lagi atau ketik *batal*.`,
        );
        return;
      }
      await msg.reply(
        '❌ Format jadwal tidak dikenali. Contoh: `besok`, `2026-12-25`, `senin,rabu`, atau `bulanan 15`. Ketik *batal* untuk membatalkan.',
      );
      return;
    }
    await db.updateScopedFlowDraft(phone, 'personal_reminder', receivingBotId, {
      ...data,
      step: 'time',
      originBotId: receivingBotId,
      scheduleType: parsed.scheduleType,
      onceDate: parsed.onceDate,
      days: parsed.days,
      monthlyDayRule: parsed.monthlyDayRule,
    });
    await msg.reply(
      '⏰ *Langkah 3/3 — Jam Pengingat*\nMasukkan jam dalam format 24 jam *HH:MM* (contoh: `09:30` atau `14:00`), atau ketik *batal*.',
    );
    return;
  }

  if (step === 'time') {
    const normalizedTime = normalizeHHMM(trimmed);
    if (!normalizedTime) {
      await msg.reply('❌ Format jam tidak valid. Gunakan format 24 jam *HH:MM* (mis. `09:30`), atau ketik *batal*.');
      return;
    }

    const settings = await getPersonalReminderSettings();
    if (!settings.enabled) {
      await db.updateScopedFlowDraft(phone, 'personal_reminder', receivingBotId, null);
      await msg.reply('⚠️ Fitur *Pengingat Pribadi* sedang dinonaktifkan oleh administrator.');
      return;
    }

    const activeCount = await db.countActivePersonalRemindersByOwner(phone);
    if (activeCount >= settings.maxActivePerUser) {
      await db.updateScopedFlowDraft(phone, 'personal_reminder', receivingBotId, null);
      await msg.reply(
        `⚠️ Kuota pengingat pribadi aktif Anda sudah penuh (*${activeCount}/${settings.maxActivePerUser}*). Hapus salah satu melalui *#ingatanku* dan *#hapus <nomor>* terlebih dahulu.`,
      );
      return;
    }

    await promptPersonalBotSelection({
      msg,
      phone,
      originBotId: receivingBotId,
      message: data.message ?? 'Pengingat',
      scheduleType: data.scheduleType ?? 'once',
      onceDate: data.onceDate ?? getCurrentDate(),
      days: data.days ?? [],
      monthlyDayRule: data.monthlyDayRule ?? null,
      time: normalizedTime,
    });
    return;
  }

  const options = data.options ?? [];
  if (step === 'confirm_bot') {
    const lower = trimmed.toLowerCase();
    if (!['ya', 'y', 'ok', 'oke', 'simpan', 'setuju', '1'].includes(lower)) {
      await msg.reply('Balas *ya* untuk menyimpan pengingat pribadi, atau *batal* untuk membatalkan.');
      return;
    }
    const chosen = options[0];
    if (!chosen) {
      await db.updateScopedFlowDraft(phone, 'personal_reminder', receivingBotId, null);
      await replyNoEligiblePersonalBots(msg);
      return;
    }
    await finalizePersonalReminderFromDraft({
      msg,
      phone,
      originBotId: receivingBotId,
      draft: data,
      chosenBotId: chosen.id,
      chosenBotName: chosen.name,
      chosenBotPhone: chosen.phone,
    });
    return;
  }

  // step === 'select_bot'
  const idx = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) - 1 : -1;
  const chosen = idx >= 0 && idx < options.length ? options[idx] : undefined;
  if (!chosen) {
    await msg.reply(
      `❌ Pilihan tidak valid. Balas dengan angka *1*–*${options.length}*, atau ketik *batal* untuk membatalkan.`,
    );
    return;
  }
  await finalizePersonalReminderFromDraft({
    msg,
    phone,
    originBotId: receivingBotId,
    draft: data,
    chosenBotId: chosen.id,
    chosenBotName: chosen.name,
    chosenBotPhone: chosen.phone,
  });
}

async function cmdIngatkan(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const settings = await getPersonalReminderSettings();
  if (!settings.enabled) {
    await msg.reply(
      '⚠️ Fitur *Pengingat Pribadi* sedang dinonaktifkan oleh administrator. Hubungi admin jika Anda membutuhkan fitur ini.',
    );
    return;
  }

  const user = await db.getUser(phone);
  const receivingBotId = msg.botId ?? DEFAULT_BOT_ID;
  if (!user) {
    await msg.reply(
      '🔒 Fitur *Pengingat Pribadi* hanya tersedia untuk *Verified contact*. Simpan nomor bot dan kirim pesan sapaan terlebih dahulu untuk menyelesaikan verifikasi kontak.',
    );
    return;
  }

  const eligibleBots = await listEligiblePersonalBots(phone);
  if (eligibleBots.length === 0) {
    await replyNoEligiblePersonalBots(msg);
    return;
  }

  const activeCount = await db.countActivePersonalRemindersByOwner(phone);
  if (activeCount >= settings.maxActivePerUser) {
    await msg.reply(
      `⚠️ Kuota pengingat pribadi aktif Anda sudah penuh (*${activeCount}/${settings.maxActivePerUser}*). Ketik *#ingatanku* lalu *#hapus <nomor>* untuk menghapus pengingat lama.`,
    );
    return;
  }

  const argsText = body.slice('#ingatkan'.length).trim();
  if (!argsText) {
    await db.updateScopedFlowDraft(phone, 'personal_reminder', receivingBotId, {
      step: 'message',
      originBotId: receivingBotId,
    });
    await msg.reply(
      [
        '📝 *Buat Pengingat Pribadi (Langkah 1/3)*',
        'Kirim *pesan pengingat* yang ingin Anda catat (atau ketik *batal* untuk membatalkan).',
        '',
        '_Tip cepat satu baris:_',
        '• `#ingatkan 14:30 Kirim laporan harian`',
        '• `#ingatkan besok 09:00 Rapat tim`',
        '• `#ingatkan senin,rabu 08:30 Standup`',
        '• `#ingatkan bulanan 15 09:00 Rekap bulanan`',
      ].join('\n'),
    );
    return;
  }

  const parsed = parsePersonalReminderShortcut(argsText, getCurrentDate(), getCurrentTime());
  if (!parsed.ok) {
    if (parsed.error === 'past_date') {
      await msg.reply(`❌ Tanggal tidak boleh sebelum hari ini (${getCurrentDate()}).`);
      return;
    }
    await msg.reply(
      [
        '❌ Format *#ingatkan* tidak valid. Contoh yang didukung:',
        '• `#ingatkan 14:30 Kirim laporan`',
        '• `#ingatkan besok 09:00 Rapat tim`',
        '• `#ingatkan 2026-12-25 10:00 Cek server`',
        '• `#ingatkan senin,rabu 08:30 Standup`',
        '• `#ingatkan bulanan 15 09:00 Laporan bulanan`',
        '',
        'Atau ketik *#ingatkan* tanpa argumen untuk panduan interaktif.',
      ].join('\n'),
    );
    return;
  }

  await promptPersonalBotSelection({
    msg,
    phone,
    originBotId: receivingBotId,
    message: parsed.message,
    scheduleType: parsed.scheduleType,
    onceDate: parsed.onceDate,
    days: parsed.days,
    monthlyDayRule: parsed.monthlyDayRule,
    time: parsed.time,
  });
}

async function cmdIngatanku(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const reminders = await db.listPersonalRemindersByOwner(phone);
  const argsText = body.slice('#ingatanku'.length).trim();

  // Support `#ingatanku aktif <nomor|id>` or `#ingatanku aktifkan <nomor|id>` to re-enable auto-paused items.
  const reactivateMatch = /^(?:aktif|aktifkan)\s+(\S+)$/i.exec(argsText);
  if (reactivateMatch) {
    const token = reactivateMatch[1]!;
    const idx = /^\d+$/.test(token) ? Number.parseInt(token, 10) - 1 : -1;
    const target = idx >= 0 ? reminders[idx] : reminders.find((r) => r.id === token);
    if (!target) {
      await msg.reply('❌ Pengingat pribadi tidak ditemukan. Ketik *#ingatanku* untuk melihat daftar.');
      return;
    }
    if (target.isActive) {
      await msg.reply(`ℹ️ Pengingat *${target.title}* sudah aktif.`);
      return;
    }
    const settings = await getPersonalReminderSettings();
    const activeCount = await db.countActivePersonalRemindersByOwner(phone);
    if (activeCount >= settings.maxActivePerUser) {
      await msg.reply(
        `⚠️ Kuota pengingat pribadi aktif sudah penuh (*${activeCount}/${settings.maxActivePerUser}*). Hapus salah satu dengan *#hapus <nomor>* terlebih dahulu.`,
      );
      return;
    }
    await db.reactivatePersonalReminder(target.id);
    await msg.reply(`▶️ Pengingat pribadi *${target.title}* diaktifkan kembali.`);
    return;
  }

  if (reminders.length === 0) {
    await msg.reply(
      '📌 Anda belum memiliki pengingat pribadi.\nKetik *#ingatkan* untuk membuat pengingat baru.',
    );
    return;
  }

  const [settings, bots] = await Promise.all([
    getPersonalReminderSettings(),
    db.listWhatsappBots().catch(() => []),
  ]);
  const botById = new Map(bots.map((b) => [b.id, b]));
  const activeCount = reminders.filter((r) => r.isActive).length;
  const hasAutoPaused = reminders.some((r) => !r.isActive && Boolean(r.autoPausedAt));

  const lines = [
    `📌 *Pengingat Pribadi Anda* (${activeCount}/${settings.maxActivePerUser} aktif)`,
    '─────────────────────',
  ];
  reminders.forEach((r, idx) => {
    const bot = r.botId ? botById.get(r.botId) : null;
    const botDisabled = bot?.status === 'disabled';
    const senderLabel = bot
      ? `${bot.name}${bot.phone ? ` (${bot.phone})` : ''}${botDisabled ? ' · Bot nonaktif' : ''}`
      : (r.botId ?? 'Default');
    const status = !r.isActive
      ? r.autoPausedAt
        ? '⏸️ Dijeda otomatis (tidak dibalas)'
        : '🔴 Nonaktif'
      : botDisabled
        ? '⏸️ Dijeda (bot nonaktif)'
        : '🟢 Aktif';
    lines.push(
      `${idx + 1}. *${r.title}*\n   ${status} · ⏰ ${r.time} · 📅 ${formatPersonalScheduleLabel(r)}\n   🤖 Pengirim: ${senderLabel}\n   🆔 \`${r.id}\``,
    );
  });
  lines.push('', 'Hapus: `#hapus <nomor>`');
  if (hasAutoPaused) {
    lines.push('Aktifkan kembali yang dijeda: `#ingatanku aktif <nomor>` atau *#aktif*');
  }
  await msg.reply(lines.join('\n'));
}

async function cmdHapus(
  msg: IncomingMessage,
  phone: string,
  body: string,
): Promise<void> {
  const token = body.slice('#hapus'.length).trim().split(/\s+/)[0] ?? '';
  if (!token) {
    await msg.reply('Format: `#hapus <nomor|id>` — lihat daftar pengingat Anda dengan *#ingatanku*.');
    return;
  }

  const reminders = await db.listPersonalRemindersByOwner(phone);
  if (reminders.length === 0) {
    await msg.reply('📌 Anda tidak memiliki pengingat pribadi untuk dihapus.');
    return;
  }

  const idx = /^\d+$/.test(token) ? Number.parseInt(token, 10) - 1 : -1;
  const target = idx >= 0 ? reminders[idx] : reminders.find((r) => r.id === token);
  if (!target) {
    await msg.reply('❌ Pengingat pribadi tidak ditemukan. Periksa nomor atau ID melalui *#ingatanku*.');
    return;
  }

  await stopFollowups('reminder_deleted', { reminderId: target.id });
  const deliveryCount = await db.countDeliveriesForReminder(target.id).catch(() => 0);
  if (deliveryCount > 0) {
    await db.softDeleteReminderDefinition(target.id);
  } else {
    await db.deleteReminderDefinition(target.id);
  }
  await msg.reply(`🗑️ Pengingat pribadi *${target.title}* berhasil dihapus.`);
}

async function cmdAktif(msg: IncomingMessage, phone: string): Promise<void> {
  const today = getCurrentDate();
  const cancelled = await db.cancelActiveMutesBySource(phone, 'self_service', today);

  // Also re-enable any auto-paused Personal reminders up to the user's active quota.
  const autoPaused = await db.listAutoPausedPersonalRemindersByOwner(phone);
  let reactivatedCount = 0;
  if (autoPaused.length > 0) {
    const settings = await getPersonalReminderSettings();
    let activeCount = await db.countActivePersonalRemindersByOwner(phone);
    for (const item of autoPaused) {
      if (activeCount >= settings.maxActivePerUser) break;
      const ok = await db.reactivatePersonalReminder(item.id);
      if (ok) {
        reactivatedCount += 1;
        activeCount += 1;
      }
    }
  }

  if (cancelled > 0 || reactivatedCount > 0) {
    const parts: string[] = [];
    if (cancelled > 0) {
      parts.push('▶️ *Mute window diakhiri.* Reminder Anda aktif kembali seperti biasa.');
    }
    if (reactivatedCount > 0) {
      parts.push(`📌 *${reactivatedCount} pengingat pribadi* yang dijeda otomatis kini diaktifkan kembali.`);
    }
    await msg.reply(parts.join('\n'));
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

type BroadcastDraft = {
  step: 'select_bot' | 'confirm';
  originBotId: string;
  message: string;
  options?: Array<{ id: string; name: string; phone: string | null }>;
  targetBotId?: string;
  targetBotName?: string;
  targetBotPhone?: string | null;
  audienceFingerprint?: string;
  eligibleCount?: number;
  skippedBlocked?: number;
  skippedCold?: number;
  truncated?: boolean;
  candidatesCount?: number;
  maxRecipients?: number;
};

function readBroadcastDraftForBot(
  flow: db.FlowStateRecord | null,
  botId: string,
): BroadcastDraft | null {
  if (!flow || !flow.data || typeof flow.data !== 'object') {
    return null;
  }
  const raw = flow.data as Record<string, unknown>;
  if (raw.draftsByKind && typeof raw.draftsByKind === 'object' && !Array.isArray(raw.draftsByKind)) {
    const kindMap = (raw.draftsByKind as Record<string, unknown>).broadcast;
    if (kindMap && typeof kindMap === 'object' && !Array.isArray(kindMap)) {
      const entry = (kindMap as Record<string, unknown>)[botId];
      return entry && typeof entry === 'object' ? (entry as BroadcastDraft) : null;
    }
    return null;
  }
  if (flow.kind !== 'broadcast') return null;
  if (raw.drafts && typeof raw.drafts === 'object' && !Array.isArray(raw.drafts)) {
    const entry = (raw.drafts as Record<string, unknown>)[botId];
    return entry && typeof entry === 'object' ? (entry as BroadcastDraft) : null;
  }
  return null;
}

function computeAudienceFingerprint(phones: string[]): string {
  const sorted = [...new Set(phones)].sort();
  return createHash('sha256').update(sorted.join(',')).digest('hex').slice(0, 24);
}

function buildBlastExcerpt(message: string, maxLen = 140): string {
  const compact = message.replace(/\s+/g, ' ').trim();
  return compact.length <= maxLen ? compact : `${compact.slice(0, maxLen - 1)}…`;
}

async function computeBlastAudienceForBot(params: {
  senderPhone: string;
  targetBot: { id: string; name: string; phone: string | null };
  allBots: Array<{ id: string; phone: string | null }>;
}) {
  const allUsers = await db.getAllActiveUsers();
  let maxRecipients = env.BLAST_MAX_RECIPIENTS;
  try {
    const ops = await operationalSettings.getAll();
    maxRecipients = ops['antiBan.blastMaxRecipients'];
  } catch {
    // Fall back to environment defaults if settings store is temporarily unavailable.
  }
  const botPhones = params.allBots
    .map((b) => b.phone)
    .filter((ph): ph is string => Boolean(ph));

  // Always enforce per-bot verification and exclude issuing admin & all bot numbers
  // regardless of older optional BLAST_SKIP_COLD_CONTACTS settings (#128).
  const selection = await selectBlastRecipients({
    allPhones: allUsers.map((u) => u.phone),
    senderPhone: params.senderPhone,
    botPhone: params.targetBot.phone ?? defaults.BOT_PHONE,
    botId: params.targetBot.id,
    botPhones,
    maxRecipients,
    skipColdContacts: true,
    getPhonesWithInteraction: (phones) => db.listVerifiedPhonesForBot(params.targetBot.id, phones),
  });
  return { selection, maxRecipients };
}

function formatBlastPreviewMessage(params: {
  botName: string;
  botPhone: string | null;
  message: string;
  selection: Awaited<ReturnType<typeof selectBlastRecipients>>;
  maxRecipients: number;
  refreshed?: boolean;
}): string {
  const lines = [
    params.refreshed
      ? '🔄 *Pratinjau Blast Diperbarui (Daftar Penerima Berubah)*'
      : '📢 *Pratinjau Broadcast*',
    `• 🤖 Pengirim: *${params.botName}*${params.botPhone ? ` (${params.botPhone})` : ''}`,
    `• 📝 Ringkasan pesan: _"${buildBlastExcerpt(params.message)}"_`,
    `• ✅ Penerima memenuhi syarat: *${params.selection.validPhones.length}*`,
    `• ❄️ Dilewati (belum terverifikasi di bot ini): *${params.selection.skippedCold}*`,
    `• 🚫 Dilewati (dibatasi WhatsApp 463): *${params.selection.skippedBlocked}*`,
  ];
  if (params.selection.truncated) {
    lines.push(
      `• ✂️ Terpotong dari *${params.selection.candidatesCount}* (batas ${params.maxRecipients})`,
    );
  }
  lines.push(
    '',
    'Balas *KIRIM* (atau *ya*) untuk mengirim broadcast ini, atau *batal* untuk membatalkan.',
  );
  return lines.join('\n');
}

async function prepareAndSendBlastPreview(params: {
  msg: IncomingMessage;
  senderPhone: string;
  originBotId: string;
  targetBot: { id: string; name: string; phone: string | null };
  allBots: Array<{ id: string; phone: string | null }>;
  message: string;
  refreshed?: boolean;
}): Promise<boolean> {
  const { selection, maxRecipients } = await computeBlastAudienceForBot({
    senderPhone: params.senderPhone,
    targetBot: params.targetBot,
    allBots: params.allBots,
  });

  if (selection.candidatesCount === 0) {
    await db.updateScopedFlowDraft(params.senderPhone, 'broadcast', params.originBotId, null);
    await params.msg.reply('📢 Tidak ada penerima broadcast.');
    return false;
  }

  if (selection.validPhones.length === 0) {
    await db.updateScopedFlowDraft(params.senderPhone, 'broadcast', params.originBotId, null);
    await params.msg.reply(
      `📢 Semua penerima dilewati untuk *${params.targetBot.name}* (terblokir 463: ${selection.skippedBlocked}, kontak dingin: ${selection.skippedCold}). Blast dibatalkan.`,
    );
    return false;
  }

  const draft: BroadcastDraft = {
    step: 'confirm',
    originBotId: params.originBotId,
    message: params.message,
    targetBotId: params.targetBot.id,
    targetBotName: params.targetBot.name,
    targetBotPhone: params.targetBot.phone,
    audienceFingerprint: computeAudienceFingerprint(selection.validPhones),
    eligibleCount: selection.validPhones.length,
    skippedBlocked: selection.skippedBlocked,
    skippedCold: selection.skippedCold,
    truncated: selection.truncated,
    candidatesCount: selection.candidatesCount,
    maxRecipients,
  };
  await db.updateScopedFlowDraft(params.senderPhone, 'broadcast', params.originBotId, draft);
  await params.msg.reply(
    formatBlastPreviewMessage({
      botName: params.targetBot.name,
      botPhone: params.targetBot.phone,
      message: params.message,
      selection,
      maxRecipients,
      refreshed: params.refreshed,
    }),
  );
  return true;
}

async function handleBroadcastFlow(
  msg: IncomingMessage,
  senderPhone: string,
  body: string,
  receivingBotId: string,
  draft: BroadcastDraft,
): Promise<void> {
  const trimmed = body.trim();
  const lower = trimmed.toLowerCase();

  if (lower === 'batal' || lower === '#batal') {
    await db.updateScopedFlowDraft(senderPhone, 'broadcast', receivingBotId, null);
    await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, {
      ...(draft.targetBotId ? { botId: draft.targetBotId } : {}),
      outcome: 'cancelled',
    });
    await msg.reply('❌ Broadcast dibatalkan.');
    return;
  }

  if (draft.step === 'select_bot') {
    const options = draft.options ?? [];
    const idx = /^\d+$/.test(trimmed) ? Number.parseInt(trimmed, 10) - 1 : -1;
    const chosen = idx >= 0 && idx < options.length ? options[idx] : undefined;
    if (!chosen) {
      await msg.reply(
        `❌ Pilihan tidak valid. Balas angka *1*–*${options.length}* untuk memilih pengirim broadcast, atau ketik *batal*.`,
      );
      return;
    }
    const allBots = await db.listWhatsappBots().catch(() => []);
    const liveBot = allBots.find((b) => b.id === chosen.id);
    if (!liveBot || liveBot.status !== 'active') {
      await db.updateScopedFlowDraft(senderPhone, 'broadcast', receivingBotId, null);
      await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, {
        botId: chosen.id,
        outcome: 'cancelled_bot_disabled',
      });
      await msg.reply(`⚠️ Bot *${chosen.name}* tidak lagi aktif. Broadcast dibatalkan.`);
      return;
    }
    await prepareAndSendBlastPreview({
      msg,
      senderPhone,
      originBotId: receivingBotId,
      targetBot: liveBot,
      allBots,
      message: draft.message,
    });
    return;
  }

  // step === 'confirm'
  if (!['kirim', 'ya', 'y', 'setuju', 'konfirmasi'].includes(lower)) {
    await msg.reply(
      'Balas *KIRIM* (atau *ya*) untuk mengonfirmasi broadcast sesuai pratinjau di atas, atau ketik *batal* untuk membatalkan.',
    );
    return;
  }

  // Consume the confirmation draft atomically once so repeated/concurrent confirmations cannot double-enqueue.
  const consumed = (await db.consumeScopedFlowDraft(
    senderPhone,
    'broadcast',
    receivingBotId,
  )) as BroadcastDraft | null;
  if (!consumed || consumed.step !== 'confirm' || !consumed.targetBotId) {
    await msg.reply('ℹ️ Konfirmasi broadcast ini sudah diproses atau tidak lagi aktif.');
    return;
  }

  // Recheck admin permission at confirmation time.
  if (!(await db.isAdmin(senderPhone))) {
    await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, {
      botId: consumed.targetBotId,
      outcome: 'cancelled_not_admin',
    });
    await msg.reply('⚠️ Anda tidak lagi memiliki izin admin untuk mengirim broadcast.');
    return;
  }

  // Recheck target bot status at confirmation time.
  const allBots = await db.listWhatsappBots().catch(() => []);
  const targetBot = allBots.find((b) => b.id === consumed.targetBotId);
  if (!targetBot || targetBot.status !== 'active') {
    await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, {
      botId: consumed.targetBotId,
      outcome: 'cancelled_bot_disabled',
    });
    await msg.reply(
      `⚠️ Bot pengirim *${consumed.targetBotName ?? consumed.targetBotId}* sedang dinonaktifkan. Broadcast dibatalkan.`,
    );
    return;
  }

  // Recheck audience eligibility right before enqueueing.
  const { selection, maxRecipients } = await computeBlastAudienceForBot({
    senderPhone,
    targetBot,
    allBots,
  });
  if (selection.validPhones.length === 0) {
    await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, {
      botId: targetBot.id,
      outcome: 'cancelled_empty_audience',
    });
    await msg.reply(
      `📢 Tidak ada lagi penerima yang memenuhi syarat untuk *${targetBot.name}*. Broadcast dibatalkan.`,
    );
    return;
  }

  const freshFingerprint = computeAudienceFingerprint(selection.validPhones);
  if (freshFingerprint !== consumed.audienceFingerprint) {
    await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, {
      botId: targetBot.id,
      outcome: 'preview_refreshed',
      eligibleCount: selection.validPhones.length,
    });
    const refreshedDraft: BroadcastDraft = {
      ...consumed,
      audienceFingerprint: freshFingerprint,
      eligibleCount: selection.validPhones.length,
      skippedBlocked: selection.skippedBlocked,
      skippedCold: selection.skippedCold,
      truncated: selection.truncated,
      candidatesCount: selection.candidatesCount,
      maxRecipients,
    };
    await db.updateScopedFlowDraft(senderPhone, 'broadcast', receivingBotId, refreshedDraft);
    await msg.reply(
      formatBlastPreviewMessage({
        botName: targetBot.name,
        botPhone: targetBot.phone,
        message: consumed.message,
        selection,
        maxRecipients,
        refreshed: true,
      }),
    );
    return;
  }

  // Enqueue each recipient as a persistent, retryable, throttled notification job via targetBot.
  const { enqueued } = await enqueueBroadcast({
    phones: selection.validPhones,
    message: `📢 *[BROADCAST]*\n\n${consumed.message}`,
    botId: targetBot.id,
  });
  metrics.blastTotal.inc({ result: 'queued' }, enqueued);
  await auditWhatsappAdmin(senderPhone, 'wa_broadcast', 'broadcast', null, {
    botId: targetBot.id,
    enqueued,
    skippedBlocked: selection.skippedBlocked,
    skippedCold: selection.skippedCold,
    outcome: 'enqueued',
  });

  const parts = [
    `📢 *Broadcast diantrikan.*`,
    `• 🤖 Pengirim: *${targetBot.name}*${targetBot.phone ? ` (${targetBot.phone})` : ''}`,
    `• 📨 Diantrikan: *${enqueued}*`,
  ];
  if (selection.skippedBlocked > 0)
    parts.push(`• 🚫 Dilewati (terblokir 463): *${selection.skippedBlocked}*`);
  if (selection.skippedCold > 0)
    parts.push(`• ❄️ Dilewati (kontak dingin): *${selection.skippedCold}*`);
  if (selection.truncated) {
    parts.push(
      `• ✂️ Terpotong dari *${selection.candidatesCount}* (batas ${maxRecipients})`,
    );
  }
  await msg.reply(parts.join('\n'));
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

  const receivingBotId = msg.botId ?? DEFAULT_BOT_ID;
  const [allBots, primaryId] = await Promise.all([
    db.listWhatsappBots().catch(() => []),
    db.getPrimaryWhatsappBotId().catch(() => null),
  ]);
  const activeBots = allBots
    .filter((b) => b.status === 'active')
    .sort((a, b) => {
      if (a.id === primaryId) return -1;
      if (b.id === primaryId) return 1;
      return a.name.localeCompare(b.name);
    });

  if (activeBots.length === 0) {
    await msg.reply('⚠️ Tidak ada akun WhatsApp aktif yang dapat mengirim broadcast saat ini.');
    return;
  }

  if (activeBots.length === 1) {
    await prepareAndSendBlastPreview({
      msg,
      senderPhone,
      originBotId: receivingBotId,
      targetBot: activeBots[0]!,
      allBots,
      message: text,
    });
    return;
  }

  const draft: BroadcastDraft = {
    step: 'select_bot',
    originBotId: receivingBotId,
    message: text,
    options: activeBots.map((b) => ({ id: b.id, name: b.name, phone: b.phone })),
  };
  await db.updateScopedFlowDraft(senderPhone, 'broadcast', receivingBotId, draft);
  const optionLines = activeBots.map(
    (b, idx) => `${idx + 1}. *${b.name}*${b.phone ? ` (${b.phone})` : ''}`,
  );
  await msg.reply(
    [
      '📢 *Pilih Akun Pengirim Broadcast*',
      `• 📝 Ringkasan pesan: _"${buildBlastExcerpt(text)}"_`,
      '',
      ...optionLines,
      '',
      `Balas dengan nomor pilihan (*1*–*${activeBots.length}*), atau *batal* untuk membatalkan.`,
    ].join('\n'),
  );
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
  if (reminder.scope === 'personal') {
    await msg.reply(
      '🔒 Pengingat pribadi bersifat privat dan hanya dapat dikelola oleh pemiliknya (read-only bagi admin).',
    );
    return;
  }
  if (!reminder.botId) {
    await msg.reply(`⚠️ Reminder *${reminder.title}* belum memiliki pengirim WhatsApp yang valid.`);
    return;
  }
  const assignedBot = await db.getWhatsappBotById(reminder.botId);
  if (!assignedBot) {
    await msg.reply(`⚠️ Bot pengirim untuk *${reminder.title}* tidak ditemukan.`);
    return;
  }
  if (assignedBot.status !== 'active') {
    await msg.reply(
      `⚠️ Bot pengirim *${assignedBot.name}* sedang ${assignedBot.status === 'disabled' ? 'dinonaktifkan' : 'belum dipasangkan'}. Aktifkan bot tersebut sebelum mengirim tes.`,
    );
    return;
  }
  const verifiedForAssignedBot = await db.isUserVerifiedForBot(phone, assignedBot.id);
  if (!verifiedForAssignedBot) {
    const linkLine = assignedBot.phone
      ? `\nLink aktivasi: https://wa.me/${assignedBot.phone}?text=Halo`
      : '';
    await msg.reply(
      `🔒 Anda belum terverifikasi pada bot pengirim *${assignedBot.name}*${assignedBot.phone ? ` (${assignedBot.phone})` : ''}. Kirim pesan sapaan ke nomor tersebut terlebih dahulu agar tes pengingat dapat dikirim.${linkLine}`,
    );
    return;
  }
  if (await isReachOutBlocked(phone, assignedBot.id)) {
    await msg.reply(
      `⚠️ Pengiriman dari *${assignedBot.name}* ke nomor Anda sedang dibatasi oleh WhatsApp (error 463). Kirim pesan ke *${assignedBot.name}* untuk mencabut pembatasan.`,
    );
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
    botId: assignedBot.id,
  });
  if (deliveryId) {
    await msg.reply(`Reminder test *${reminder.title}* masuk antrean kirim melalui *${assignedBot.name}*.`);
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
  const reminders = (await db.listReminderDefinitions(true)).filter(
    (reminder) => reminder.scope !== 'personal',
  );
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
  const existingPersonal = await db.getReminderDefinitionById(id);
  if (existingPersonal?.scope === 'personal') {
    await msg.reply(
      '🔒 Pengingat pribadi bersifat privat dan tidak dapat ditimpa oleh admin (read-only).',
    );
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
  if (existing.scope === 'personal') {
    await msg.reply(
      '🔒 Pengingat pribadi bersifat privat dan tidak dapat diubah oleh admin (read-only).',
    );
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
  const existing = await db.getReminderDefinitionById(parts[1]);
  if (!existing) {
    await msg.reply(`Reminder ${parts[1]} tidak ditemukan.`);
    return;
  }
  if (existing.scope === 'personal') {
    await msg.reply(
      '🔒 Pengingat pribadi bersifat privat dan statusnya tidak dapat diubah oleh admin (read-only).',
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
  const receivingBotId = msg.botId ?? DEFAULT_BOT_ID;
  const pendings = await db.listPendingReminders(phone, currentDate, receivingBotId);
  const quotedId = msg.quotedMessageId ?? null;

  // Resolve quoted message strictly within this bot's conversation first so a quoted
  // one-way reminder can never fall through and confirm an unrelated pending reminder.
  let quotedReminderIdFromDelivery: string | null = null;
  if (quotedId && !pendings.some((p) => p.waMessageId === quotedId)) {
    quotedReminderIdFromDelivery = await db.findReminderIdByWaMessageId(
      phone,
      currentDate,
      quotedId,
      receivingBotId,
    );
  }

  if (pendings.length === 0) return false;

  const user = await db.getUser(phone);
  const name = user?.name ?? 'kamu';

  let ops: Partial<ReminderPolicySettings> = {};
  try {
    ops = await operationalSettings.getAll();
  } catch {
    // Fall back to defaults.
  }

  const lookupIds = new Set(pendings.map((p) => p.reminderId));
  if (quotedReminderIdFromDelivery) lookupIds.add(quotedReminderIdFromDelivery);
  const defList = await db.listReminderDefinitionsByIds([...lookupIds]);
  const defById = new Map(defList.map((d) => [d.id, d]));

  if (quotedReminderIdFromDelivery) {
    const quotedDef = defById.get(quotedReminderIdFromDelivery);
    const quotedPolicy = quotedDef ? resolveEffectiveReminderPolicy(quotedDef, ops) : null;
    if (quotedPolicy?.ackMode === 'none') {
      return false;
    }
  }

  const allEntries = pendings.map((p) => {
    const def = defById.get(p.reminderId);
    const policy = def ? resolveEffectiveReminderPolicy(def, ops) : null;
    return {
      pending: p,
      def,
      policy,
      title: def?.title ?? p.reminderId,
    };
  });

  if (quotedId) {
    const quotedAny = allEntries.find((entry) => entry.pending.waMessageId === quotedId);
    if (quotedAny && (quotedAny.policy?.ackMode ?? 'any_reply') === 'none') {
      return false;
    }
  }

  const activePendings = allEntries.filter(
    (entry) => (entry.policy?.ackMode ?? 'any_reply') !== 'none',
  );

  if (activePendings.length === 0) return false;

  // 1. Check quote-reply priority first (within this bot conversation only).
  let quotedEntry = quotedId
    ? activePendings.find((entry) => entry.pending.waMessageId === quotedId)
    : undefined;
  if (quotedId && !quotedEntry && quotedReminderIdFromDelivery) {
    quotedEntry = activePendings.find((entry) => entry.pending.reminderId === quotedReminderIdFromDelivery);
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
    if (matchedEntry.def?.scope === 'personal') {
      await db.resetPersonalReminderStreak(targetId);
    }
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
  botId?: string | null,
): Promise<void> {
  await db.setPendingReminderContext(phone, reminderId, getCurrentDate(), waMessageId, botId);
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
  if (cmd === '#ingatkan') {
    await cmdIngatkan(msg, phone, body);
    return;
  }
  if (cmd === '#ingatanku') {
    await cmdIngatanku(msg, phone, body);
    return;
  }
  if (cmd === '#hapus') {
    await cmdHapus(msg, phone, body);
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

  const receivingBotId = msg.botId ?? 'bot_default';

  // WhatsApp can emit history/push notifications with an empty `body`.
  // Ignore those so non-user events never lift reach-out blocks or start registration flows.
  if (!interactive && body.length === 0) return;

  // User sent a qualifying inbound message on this bot → lift reach-out suppression for THIS bot only.
  clearReachOut(phone, receivingBotId).catch((e: unknown) => {
    logger.warn({ e, phone, botId: receivingBotId }, '[Handler] clearReachOut failed');
  });

  const skipRate = await shouldSkipRateLimit(phone, body, receivingBotId);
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
  const personalDraft = readPersonalDraftForBot(flow, receivingBotId);
  if (personalDraft) {
    await handlePersonalReminderFlow(msg, phone, body, receivingBotId, personalDraft);
    return;
  }
  const broadcastDraft = readBroadcastDraftForBot(flow, receivingBotId);
  if (broadcastDraft) {
    await handleBroadcastFlow(msg, phone, body, receivingBotId, broadcastDraft);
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

  const trustForBot =
    typeof db.getUserBotTrust === 'function'
      ? await db.getUserBotTrust(phone, receivingBotId).catch(() => ({ contactTrust: user.contactTrust ?? 'cold', verifiedAt: user.verifiedAt ?? null }))
      : { contactTrust: user.contactTrust ?? 'cold', verifiedAt: user.verifiedAt ?? null };

  if (trustForBot.contactTrust === 'cold') {
    const isPersonalCreateCmd = body.toLowerCase().split(/\s+/)[0] === '#ingatkan';
    const promoted = await db.promoteUserToVerified(phone, receivingBotId);
    await clearReachOut(phone, receivingBotId).catch((e: unknown) => {
      logger.warn({ e, phone, botId: receivingBotId }, '[Handler] clearReachOut on cold promotion failed');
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
      const receivingBot =
        typeof db.getWhatsappBotById === 'function'
          ? await db.getWhatsappBotById(receivingBotId).catch(() => null)
          : null;
      if (receivingBot?.name && receivingBot.id !== DEFAULT_BOT_ID) {
        displayName = receivingBot.name;
      }
      const vcard = buildBotVcard({
        displayName,
        org,
        botPhone: receivingBot?.phone ?? undefined,
      });
      const vcardSendOpts = msg.botId ? { botId: receivingBotId } : undefined;
      if (isPersonalCreateCmd) {
        await msg.reply(
          `🔒 *Pengingat Pribadi memerlukan Verified contact.*\n\nHalo *${user.name}*, kontak Anda baru saja diverifikasi melalui pesan ini! Simpan kartu kontak resmi bot di bawah ini, lalu kirim ulang perintah *#ingatkan* Anda.`,
        );
        await wa.sendMessage(phone, vcard.messageContent, vcardSendOpts).catch((e: unknown) => {
          logger.warn({ e, phone, botId: receivingBotId }, '[Handler] Failed to send official vCard on activation');
        });
        return;
      }
      await msg.reply(
        `✅ *Kontak Anda kini aktif & terverifikasi!*\n\nHalo *${user.name}*, nomor WhatsApp Anda telah terverifikasi untuk menerima pengingat. Simpan kartu kontak resmi bot di bawah ini agar pengingat berjalan lancar.\n\nKetik *#help* untuk melihat panduan perintah.`,
      );
      await wa.sendMessage(phone, vcard.messageContent, vcardSendOpts).catch((e: unknown) => {
        logger.warn({ e, phone, botId: receivingBotId }, '[Handler] Failed to send official vCard on activation');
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
