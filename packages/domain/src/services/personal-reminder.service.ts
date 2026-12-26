import { defaults } from '../config/defaults';
import type { ReminderDefinition, ReminderScheduleType } from '../db/types';
import { addDaysIso } from './mute-window.service';
import { isValidMonthlyDayRule, isValidOnceDate } from './reminder-schedule.service';

export type ParsedPersonalSchedule =
  | {
      ok: true;
      scheduleType: ReminderScheduleType;
      onceDate: string | null;
      days: number[];
      monthlyDayRule: string | null;
    }
  | {
      ok: false;
      error: 'invalid_format' | 'past_date';
    };

export type ParsedPersonalReminderShortcut =
  | {
      ok: true;
      scheduleType: ReminderScheduleType;
      onceDate: string | null;
      days: number[];
      monthlyDayRule: string | null;
      time: string;
      message: string;
    }
  | {
      ok: false;
      error: 'invalid_format' | 'missing_message' | 'past_date';
    };

const TIME_RE = /^([01]?\d|2[0-3]):([0-5]\d)$/;

const WEEKDAY_MAP: Record<string, number> = {
  minggu: 0,
  ahad: 0,
  min: 0,
  senin: 1,
  sen: 1,
  selasa: 2,
  sel: 2,
  rabu: 3,
  rab: 3,
  kamis: 4,
  kam: 4,
  jumat: 5,
  "jum'at": 5,
  jum: 5,
  sabtu: 6,
  sab: 6,
};

export function normalizeHHMM(raw: string): string | null {
  const m = TIME_RE.exec(raw.trim());
  if (!m) return null;
  return `${m[1]!.padStart(2, '0')}:${m[2]!}`;
}

function parseExplicitDate(token: string, today: string): string | null {
  const lower = token.trim().toLowerCase();
  if (lower === 'hariini' || lower === 'today' || lower === 'sekali') return today;
  if (lower === 'besok' || lower === 'tomorrow') return addDaysIso(today, 1);

  if (/^\d{4}-\d{2}-\d{2}$/.test(lower)) {
    return isValidOnceDate(lower) ? lower : null;
  }

  const dmMatch = /^(\d{1,2})-(\d{1,2})(?:-(\d{4}))?$/.exec(lower);
  if (dmMatch) {
    const day = Number(dmMatch[1]);
    const month = Number(dmMatch[2]);
    const currentYear = Number(today.slice(0, 4));
    const year = dmMatch[3] ? Number(dmMatch[3]) : currentYear;
    const candidate = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    if (!isValidOnceDate(candidate)) return null;
    if (!dmMatch[3] && candidate < today) {
      const nextYear = `${year + 1}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return isValidOnceDate(nextYear) ? nextYear : null;
    }
    return candidate;
  }

  return null;
}

function parseWeekdaysToken(raw: string): number[] | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'kerja' || lower === 'weekday' || lower === 'harikerja') {
    return [1, 2, 3, 4, 5];
  }
  if (lower === 'harian' || lower === 'setiaphari' || lower === 'daily') {
    return [0, 1, 2, 3, 4, 5, 6];
  }
  const tokens = lower
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return null;
  const days = new Set<number>();
  for (const t of tokens) {
    if (WEEKDAY_MAP[t] !== undefined) {
      days.add(WEEKDAY_MAP[t]!);
    } else if (/^[0-6]$/.test(t)) {
      days.add(Number(t));
    } else {
      return null;
    }
  }
  return [...days].sort((a, b) => a - b);
}

function parseMonthlyRuleToken(raw: string): string | null {
  const lower = raw.trim().toLowerCase();
  if (lower === 'awal' || lower === 'first_workday' || lower === 'awal_kerja') {
    return 'first_workday';
  }
  if (lower === 'akhir' || lower === 'last_workday' || lower === 'akhir_kerja') {
    return 'last_workday';
  }
  const cleaned = lower.replace(/^tgl/, '');
  if (isValidMonthlyDayRule(cleaned)) return String(Number(cleaned));
  return null;
}

/**
 * Parses the interactive `#ingatkan` step 2 (schedule selection).
 * Accepts:
 * - Once: `1`, `hari ini`, `besok`, `YYYY-MM-DD`, `DD-MM[-YYYY]`
 * - Weekly: `2`, `senin,rabu`, `mingguan senin,jumat`, `setiap jumat`, `kerja`, `harian`
 * - Monthly: `3`, `bulanan 15`, `bulanan awal`, `bulanan akhir`, `tgl 15`
 */
export function parsePersonalScheduleStep(
  rawInput: string,
  today: string,
): ParsedPersonalSchedule {
  const trimmed = rawInput.trim();
  const lower = trimmed.toLowerCase();
  if (!lower) return { ok: false, error: 'invalid_format' };

  if (lower === '1' || lower === 'hari ini' || lower === 'sekali') {
    return {
      ok: true,
      scheduleType: 'once',
      onceDate: today,
      days: [],
      monthlyDayRule: null,
    };
  }
  if (lower === '2') {
    return {
      ok: true,
      scheduleType: 'weekly',
      onceDate: null,
      days: [1, 2, 3, 4, 5],
      monthlyDayRule: null,
    };
  }
  if (lower === '3') {
    return {
      ok: true,
      scheduleType: 'monthly',
      onceDate: null,
      days: [],
      monthlyDayRule: '1',
    };
  }

  const explicitDate = parseExplicitDate(lower.replace(/^sekali\s+/, ''), today);
  if (explicitDate) {
    if (explicitDate < today) return { ok: false, error: 'past_date' };
    return {
      ok: true,
      scheduleType: 'once',
      onceDate: explicitDate,
      days: [],
      monthlyDayRule: null,
    };
  }

  if (lower.startsWith('bulanan ') || lower.startsWith('tgl ')) {
    const rest = lower.replace(/^(bulanan|tgl)\s+/, '').trim();
    const rule = parseMonthlyRuleToken(rest);
    if (!rule) return { ok: false, error: 'invalid_format' };
    return {
      ok: true,
      scheduleType: 'monthly',
      onceDate: null,
      days: [],
      monthlyDayRule: rule,
    };
  }

  const weeklyBody = lower
    .replace(/^(mingguan|setiap)\s+/, '')
    .replace(/^hari\s+kerja$/, 'kerja')
    .replace(/^hari$/, 'harian')
    .trim();
  const days = parseWeekdaysToken(weeklyBody);
  if (days) {
    return {
      ok: true,
      scheduleType: 'weekly',
      onceDate: null,
      days,
      monthlyDayRule: null,
    };
  }

  return { ok: false, error: 'invalid_format' };
}

/**
 * Parses a single-line `#ingatkan <schedule/time> <message>` shortcut.
 */
export function parsePersonalReminderShortcut(
  argsText: string,
  today: string,
  currentTime: string,
): ParsedPersonalReminderShortcut {
  const tokens = argsText.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return { ok: false, error: 'invalid_format' };

  // Find the first HH:MM token in the first 3 tokens.
  let timeIdx = -1;
  let normalizedTime: string | null = null;
  const maxScan = Math.min(tokens.length, 4);
  for (let i = 0; i < maxScan; i += 1) {
    const parsedTime = normalizeHHMM(tokens[i]!);
    if (parsedTime) {
      timeIdx = i;
      normalizedTime = parsedTime;
      break;
    }
  }

  if (timeIdx === -1 || !normalizedTime) {
    return { ok: false, error: 'invalid_format' };
  }

  const message = tokens.slice(timeIdx + 1).join(' ').trim();
  if (!message) {
    return { ok: false, error: 'missing_message' };
  }

  if (timeIdx === 0) {
    // Bare `HH:MM <message>`: once today if time is still ahead, else tomorrow.
    const onceDate = normalizedTime > currentTime ? today : addDaysIso(today, 1);
    return {
      ok: true,
      scheduleType: 'once',
      onceDate,
      days: [],
      monthlyDayRule: null,
      time: normalizedTime,
      message,
    };
  }

  const scheduleRaw = tokens.slice(0, timeIdx).join(' ');
  const schedule = parsePersonalScheduleStep(scheduleRaw, today);
  if (!schedule.ok) {
    return { ok: false, error: schedule.error };
  }

  return {
    ok: true,
    scheduleType: schedule.scheduleType,
    onceDate: schedule.onceDate,
    days: schedule.days,
    monthlyDayRule: schedule.monthlyDayRule,
    time: normalizedTime,
    message,
  };
}

export function buildPersonalReminderTitle(message: string): string {
  const singleLine = message.replace(/\s+/g, ' ').trim();
  if (singleLine.length <= 60) return singleLine;
  return `${singleLine.slice(0, 57).trimEnd()}...`;
}

export function buildPersonalReminderTemplate(message: string): string {
  return [
    '📌 *Pengingat Pribadi*',
    '─────────────────────',
    message.trim(),
    '',
    'Balas pesan ini jika sudah selesai ✅',
  ].join('\n');
}

export function formatPersonalScheduleLabel(
  def: Pick<ReminderDefinition, 'scheduleType' | 'onceDate' | 'days' | 'monthlyDayRule'>,
): string {
  const type = def.scheduleType ?? 'weekly';
  if (type === 'once') return `Sekali (${def.onceDate ?? '-'})`;
  if (type === 'monthly') {
    if (def.monthlyDayRule === 'first_workday') return 'Bulanan (Hari kerja pertama)';
    if (def.monthlyDayRule === 'last_workday') return 'Bulanan (Hari kerja terakhir)';
    return `Bulanan (Tgl ${def.monthlyDayRule ?? '-'})`;
  }
  try {
    const days = JSON.parse(def.days) as number[];
    if (Array.isArray(days) && days.length > 0) {
      return `Mingguan (${days.map((d) => defaults.HARI_NAMES[d] ?? String(d)).join(', ')})`;
    }
  } catch {
    // ignore
  }
  return 'Mingguan';
}
