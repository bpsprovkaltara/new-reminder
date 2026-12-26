export const defaults = {
  PRIMARY_ADMIN: process.env.PRIMARY_ADMIN ?? '',
  BOT_PHONE: process.env.BOT_PHONE ?? '',
  REMINDER_PAGI: '07:25',
  REMINDER_SORE: '16:05',
  HARI_KERJA: [1, 2, 3, 4, 5],
  HARI_NAMES: ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'],
  HARI_MAP: {
    minggu: 0, min: 0,
    senin: 1, sen: 1,
    selasa: 2, sel: 2,
    rabu: 3, rab: 3,
    kamis: 4, kam: 4,
    jumat: 5, jum: 5,
    sabtu: 6, sab: 6,
  },
  /**
   * Follow-up delays in minutes (not linear). Rationale:
   * docs/architecture.md § "Fibonacci follow-up rationale".
   * Consumed only by the ReminderDelivery lifecycle module when it records a
   * SENT outcome and schedules the next Follow-up.
   */
  FIBONACCI_INTERVALS: [5, 8, 13, 21, 34, 55, 89, 144, 233, 377],
  RATE_LIMIT_MAX_MESSAGES: 10,
  RATE_LIMIT_WINDOW_SECONDS: 60,
  WEEKLY_RECAP_CMD: '#rekapmingguan',
  HEALTH_REPORT_HOUR: 6,
  HEALTH_REPORT_MINUTE: 0,
  HOLIDAY_SYNC_HOUR: 3,
  HOLIDAY_SYNC_MINUTE: 0,
  MESSAGES: {
    BOT_RECOVERED: '🔄 *Bot Reminder* tersambung kembali setelah terputus {duration} · {time}',
    REGISTRATION_WELCOME: [
      '👋 *Halo! Selamat datang di Reminder Absensi.*',
      '',
      'Silakan kirimkan *nama lengkap* kamu untuk mendaftar.',
      '_Contoh: Budi Santoso_',
    ].join('\n'),
    REGISTRATION_INVALID: [
      '❌ *Nama tidak valid.*',
      '',
      'Nama minimal 2 karakter dan bukan angka saja.',
    ].join('\n'),
    RATE_LIMIT_EXCEEDED: '⚠️ Terlalu banyak pesan. Tunggu *{seconds} detik* lalu coba lagi.',
    CONFIRMED: '✅ *{title}* telah dikonfirmasi · Terima kasih, *{name}*!',
    ALREADY_CONFIRMED: 'ℹ️ *{title}* hari ini sudah dikonfirmasi pukul *{time}*.',
    REMINDER_PAGI: [
      '🌅 *Pengingat Pagi*',
      '─────────────────────',
      'Halo *{name}*, jangan lupa menyelesaikan agenda pagi hari ini.',
      '',
      'Balas pesan ini jika sudah selesai ✅',
      '_Maks pengingat susulan: {maxpengingat}×_',
    ].join('\n'),
    REMINDER_SORE: [
      '🌇 *Pengingat Sore*',
      '─────────────────────',
      'Halo *{name}*, jangan lupa menyelesaikan agenda sore sebelum selesai jam kerja.',
      '',
      'Balas pesan ini jika sudah selesai ✅',
      '_Maks pengingat susulan: {maxpengingat}×_',
    ].join('\n'),
    FOLLOWUP_TIER1: '⏰ *[{count}/{max}]* Pengingat *{title}* — Halo *{name}*, mohon segera ditindaklanjuti. Balas pesan ini jika sudah selesai.',
    FOLLOWUP_TIER2: '🔔 *[{count}/{max}]* Pengingat *{title}* — Halo *{name}*, mohon segera dikonfirmasi jika sudah selesai.',
    FOLLOWUP_TIER3: '🚨 *PENTING [{count}/{max}]* — *{name}*, mohon segera selesaikan *{title}* dan balas pesan ini.',
    DAILY_HEALTH_REPORT: [
      '📊 *Laporan Harian Bot*',
      '─────────────────────',
      '📅 Tanggal: {date}',
      '🕐 Waktu: {time}',
      '📱 WhatsApp: {wa_status}',
      '🗄 Database: {db_status}',
      '',
      '👥 Total user: {total_users}',
      '✅ User aktif: {active_users}',
      '🏖 Sedang cuti: {on_leave}',
      '',
      '📈 {completion_summary}',
      '',
      '📬 Pengiriman: sent {sent} · gagal {failed} · kedaluwarsa {expired} · skip {skipped}',
    ].join('\n'),
  },
} as const;

