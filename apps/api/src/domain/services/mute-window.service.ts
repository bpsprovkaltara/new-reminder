import { defaults } from '../config/defaults';

export type ParsedMuteArgs =
  | {
      ok: true;
      startDate: string;
      endDate: string;
      days: number;
      reason: string;
      explicit: boolean;
    }
  | {
      ok: false;
      error: 'invalid_format' | 'invalid_date' | 'past_date' | 'invalid_range';
    }
  | {
      ok: false;
      error: 'exceeds_max_days';
      days: number;
      maxDays: number;
    };

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DD_MM_RE = /^(\d{1,2})-(\d{1,2})$/;
const DD_MM_YYYY_RE = /^(\d{1,2})-(\d{1,2})-(\d{4})$/;
const DAYS_SHORT_RE = /^(\d+)h$/i;
const POSITIVE_INT_RE = /^(\d+)$/;

function toUtcDate(year: number, month: number, day: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (
    d.getUTCFullYear() !== year ||
    d.getUTCMonth() !== month - 1 ||
    d.getUTCDate() !== day
  ) {
    return null;
  }
  return d;
}

function formatUtcIso(d: Date): string {
  const y = String(d.getUTCFullYear()).padStart(4, '0');
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseIsoDate(iso: string): Date | null {
  const match = ISO_DATE_RE.exec(iso);
  if (!match) return null;
  return toUtcDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

export function addDaysIso(iso: string, deltaDays: number): string {
  const d = parseIsoDate(iso);
  if (!d) throw new Error(`Invalid ISO date: ${iso}`);
  d.setUTCDate(d.getUTCDate() + deltaDays);
  return formatUtcIso(d);
}

function diffDaysIso(startIso: string, endIso: string): number {
  const s = parseIsoDate(startIso);
  const e = parseIsoDate(endIso);
  if (!s || !e) return NaN;
  return Math.round((e.getTime() - s.getTime()) / 86_400_000);
}

const WEEKDAY_MAP: Record<string, number> = {
  ...defaults.HARI_MAP,
  jumat: 5,
  "jum'at": 5,
};

/**
 * Parses WhatsApp `#cuti` / `#izin` / `#jeda` arguments into a time-bounded Mute window.
 *
 * Supported formats:
 * - (empty) -> today only (1 day)
 * - `besok [note]` -> today through tomorrow (2 days)
 * - `3h [note]` or `3 hari [note]` -> N days starting today
 * - `<senin..minggu> [note]` -> today through the next upcoming weekday
 * - `DD-MM [note]` -> today through DD-MM (rolls to next year if before today)
 * - `DD-MM-YYYY [note]` -> today through DD-MM-YYYY
 * - `YYYY-MM-DD [note]` -> today through YYYY-MM-DD
 * - `YYYY-MM-DD..DD [note]` or `YYYY-MM-DD..YYYY-MM-DD [note]` -> explicit range
 */
export function parseMuteArgs(
  argsText: string,
  today: string,
  maxDays: number,
): ParsedMuteArgs {
  const trimmed = argsText.trim();
  if (!trimmed) {
    return {
      ok: true,
      startDate: today,
      endDate: today,
      days: 1,
      reason: 'Cuti',
      explicit: false,
    };
  }

  const tokens = trimmed.split(/\s+/);
  const first = tokens[0]!;
  const firstLower = first.toLowerCase();
  let startDate = today;
  let endDate: string | null = null;
  let noteStartIndex = 1;

  if (firstLower === 'besok') {
    endDate = addDaysIso(today, 1);
  } else if (DAYS_SHORT_RE.test(firstLower)) {
    const n = Number.parseInt(DAYS_SHORT_RE.exec(firstLower)![1]!, 10);
    if (n < 1) return { ok: false, error: 'invalid_format' };
    endDate = addDaysIso(today, n - 1);
  } else if (
    POSITIVE_INT_RE.test(firstLower) &&
    tokens[1]?.toLowerCase() === 'hari'
  ) {
    const n = Number.parseInt(firstLower, 10);
    if (n < 1) return { ok: false, error: 'invalid_format' };
    endDate = addDaysIso(today, n - 1);
    noteStartIndex = 2;
  } else if (Object.prototype.hasOwnProperty.call(WEEKDAY_MAP, firstLower)) {
    const targetDow = WEEKDAY_MAP[firstLower]!;
    const todayDate = parseIsoDate(today);
    if (!todayDate) return { ok: false, error: 'invalid_date' };
    const todayDow = todayDate.getUTCDay();
    const delta = (targetDow - todayDow + 7) % 7 || 7;
    endDate = addDaysIso(today, delta);
  } else if (first.includes('..')) {
    const [rawStart, rawEnd] = first.split('..');
    if (!rawStart || !rawEnd) return { ok: false, error: 'invalid_format' };
    const parsedStart = parseIsoDate(rawStart);
    if (!parsedStart) return { ok: false, error: 'invalid_date' };
    let resolvedEnd = rawEnd;
    if (!rawEnd.includes('-')) {
      const [year, month] = rawStart.split('-');
      resolvedEnd = `${year}-${month}-${rawEnd.padStart(2, '0')}`;
    }
    const parsedEnd = parseIsoDate(resolvedEnd);
    if (!parsedEnd) return { ok: false, error: 'invalid_date' };
    if (resolvedEnd < rawStart) return { ok: false, error: 'invalid_range' };
    startDate = rawStart;
    endDate = resolvedEnd;
  } else if (ISO_DATE_RE.test(first)) {
    const parsed = parseIsoDate(first);
    if (!parsed) return { ok: false, error: 'invalid_date' };
    if (first < today) return { ok: false, error: 'past_date' };
    endDate = first;
  } else if (DD_MM_YYYY_RE.test(first)) {
    const m = DD_MM_YYYY_RE.exec(first)!;
    const parsed = toUtcDate(Number(m[3]), Number(m[2]), Number(m[1]));
    if (!parsed) return { ok: false, error: 'invalid_date' };
    const iso = formatUtcIso(parsed);
    if (iso < today) return { ok: false, error: 'past_date' };
    endDate = iso;
  } else if (DD_MM_RE.test(first)) {
    const m = DD_MM_RE.exec(first)!;
    const todayYear = Number(today.slice(0, 4));
    const day = Number(m[1]);
    const month = Number(m[2]);
    let parsed = toUtcDate(todayYear, month, day);
    if (!parsed) return { ok: false, error: 'invalid_date' };
    let iso = formatUtcIso(parsed);
    if (iso < today) {
      parsed = toUtcDate(todayYear + 1, month, day);
      if (!parsed) return { ok: false, error: 'invalid_date' };
      iso = formatUtcIso(parsed);
    }
    endDate = iso;
  } else {
    return { ok: false, error: 'invalid_format' };
  }

  const days = diffDaysIso(startDate, endDate) + 1;
  if (!Number.isFinite(days) || days < 1) {
    return { ok: false, error: 'invalid_range' };
  }
  if (days > maxDays) {
    return { ok: false, error: 'exceeds_max_days', days, maxDays };
  }

  const note = tokens.slice(noteStartIndex).join(' ').trim();
  return {
    ok: true,
    startDate,
    endDate,
    days,
    reason: note || 'Cuti',
    explicit: true,
  };
}
