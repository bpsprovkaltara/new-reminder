import { describe, expect, it } from 'vitest';
import {
  formatPersonalScheduleLabel,
  parsePersonalReminderShortcut,
  parsePersonalScheduleStep,
} from '../../apps/api/src/domain/services/personal-reminder.service';

describe('personal-reminder.service', () => {
  const today = '2026-12-20';
  const currentTime = '10:00';

  describe('parsePersonalReminderShortcut', () => {
    it('parses bare HH:MM as once today when time is in the future', () => {
      const res = parsePersonalReminderShortcut('14:30 Kirim laporan harian', today, currentTime);
      expect(res).toEqual({
        ok: true,
        scheduleType: 'once',
        onceDate: '2026-12-20',
        days: [],
        monthlyDayRule: null,
        time: '14:30',
        message: 'Kirim laporan harian',
      });
    });

    it('parses bare HH:MM as once tomorrow when time has already passed today', () => {
      const res = parsePersonalReminderShortcut('08:00 Cek email pagi', today, currentTime);
      expect(res).toEqual({
        ok: true,
        scheduleType: 'once',
        onceDate: '2026-12-21',
        days: [],
        monthlyDayRule: null,
        time: '08:00',
        message: 'Cek email pagi',
      });
    });

    it('parses besok and explicit YYYY-MM-DD / DD-MM dates', () => {
      expect(parsePersonalReminderShortcut('besok 09:15 Rapat tim', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'once',
        onceDate: '2026-12-21',
        days: [],
        monthlyDayRule: null,
        time: '09:15',
        message: 'Rapat tim',
      });

      expect(parsePersonalReminderShortcut('2026-12-25 10:30 Audit data', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'once',
        onceDate: '2026-12-25',
        days: [],
        monthlyDayRule: null,
        time: '10:30',
        message: 'Audit data',
      });

      expect(parsePersonalReminderShortcut('24-12 08:30 Tutup buku', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'once',
        onceDate: '2026-12-24',
        days: [],
        monthlyDayRule: null,
        time: '08:30',
        message: 'Tutup buku',
      });
    });

    it('parses weekly shortcuts with weekday names and prefixes', () => {
      expect(parsePersonalReminderShortcut('senin,rabu 08:30 Standup mingguan', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'weekly',
        onceDate: null,
        days: [1, 3],
        monthlyDayRule: null,
        time: '08:30',
        message: 'Standup mingguan',
      });

      expect(parsePersonalReminderShortcut('setiap jumat 15:00 Rekap progres', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'weekly',
        onceDate: null,
        days: [5],
        monthlyDayRule: null,
        time: '15:00',
        message: 'Rekap progres',
      });

      expect(parsePersonalReminderShortcut('mingguan kerja 09:00 Cek tiket', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'weekly',
        onceDate: null,
        days: [1, 2, 3, 4, 5],
        monthlyDayRule: null,
        time: '09:00',
        message: 'Cek tiket',
      });
    });

    it('parses monthly shortcuts with numeric day or first/last workday', () => {
      expect(parsePersonalReminderShortcut('bulanan 15 09:00 Kirim laporan', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'monthly',
        onceDate: null,
        days: [],
        monthlyDayRule: '15',
        time: '09:00',
        message: 'Kirim laporan',
      });

      expect(parsePersonalReminderShortcut('bulanan akhir 10:00 Tutup bulan', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'monthly',
        onceDate: null,
        days: [],
        monthlyDayRule: 'last_workday',
        time: '10:00',
        message: 'Tutup bulan',
      });

      expect(parsePersonalReminderShortcut('bulanan awal 08:00 Rencana bulan', today, currentTime)).toEqual({
        ok: true,
        scheduleType: 'monthly',
        onceDate: null,
        days: [],
        monthlyDayRule: 'first_workday',
        time: '08:00',
        message: 'Rencana bulan',
      });
    });

    it('rejects missing message, invalid time, or past date', () => {
      expect(parsePersonalReminderShortcut('14:30', today, currentTime)).toEqual({
        ok: false,
        error: 'missing_message',
      });
      expect(parsePersonalReminderShortcut('25:99 Kirim laporan', today, currentTime)).toEqual({
        ok: false,
        error: 'invalid_format',
      });
      expect(parsePersonalReminderShortcut('2026-12-19 09:00 Terlambat', today, currentTime)).toEqual({
        ok: false,
        error: 'past_date',
      });
    });
  });

  describe('parsePersonalScheduleStep', () => {
    it('parses once, weekly, and monthly interactive choices', () => {
      expect(parsePersonalScheduleStep('besok', today)).toEqual({
        ok: true,
        scheduleType: 'once',
        onceDate: '2026-12-21',
        days: [],
        monthlyDayRule: null,
      });

      expect(parsePersonalScheduleStep('senin,kamis', today)).toEqual({
        ok: true,
        scheduleType: 'weekly',
        onceDate: null,
        days: [1, 4],
        monthlyDayRule: null,
      });

      expect(parsePersonalScheduleStep('bulanan 20', today)).toEqual({
        ok: true,
        scheduleType: 'monthly',
        onceDate: null,
        days: [],
        monthlyDayRule: '20',
      });

      expect(parsePersonalScheduleStep('bulanan akhir', today)).toEqual({
        ok: true,
        scheduleType: 'monthly',
        onceDate: null,
        days: [],
        monthlyDayRule: 'last_workday',
      });
    });
  });

  describe('formatPersonalScheduleLabel', () => {
    it('formats once, weekly, and monthly labels cleanly', () => {
      expect(
        formatPersonalScheduleLabel({
          scheduleType: 'once',
          onceDate: '2026-12-21',
          days: '[]',
          monthlyDayRule: null,
        }),
      ).toBe('Sekali (2026-12-21)');

      expect(
        formatPersonalScheduleLabel({
          scheduleType: 'weekly',
          onceDate: null,
          days: '[1,3]',
          monthlyDayRule: null,
        }),
      ).toBe('Mingguan (Sen, Rab)');

      expect(
        formatPersonalScheduleLabel({
          scheduleType: 'monthly',
          onceDate: null,
          days: '[]',
          monthlyDayRule: 'last_workday',
        }),
      ).toBe('Bulanan (Hari kerja terakhir)');
    });
  });
});
