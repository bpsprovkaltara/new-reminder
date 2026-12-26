import { defaults } from '../config/defaults';
import type {
  ReminderAckMode,
  ReminderDefinition,
  ReminderFollowupStrategy,
  ReminderScheduleType,
} from '../db/types';
import type { OperationalSettings } from './operational-settings.registry';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidOnceDate(value: unknown): value is string {
  if (typeof value !== 'string' || !ISO_DATE_RE.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidMonthlyDayRule(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (value === 'first_workday' || value === 'last_workday') return true;
  if (!/^\d{1,2}$/.test(value)) return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 31;
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function formatDate(year: number, month1Based: number, day: number): string {
  return `${year}-${String(month1Based).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function utcDayOfWeek(year: number, month1Based: number, day: number): number {
  return new Date(Date.UTC(year, month1Based - 1, day)).getUTCDay();
}

function isWeekday(dow: number): boolean {
  return dow >= 1 && dow <= 5;
}

/**
 * Pure date-rule evaluation for `once`, `weekly`, and `monthly` reminder definitions.
 * Holidays for the target month are pre-fetched in batch by the caller so this stays O(1) I/O.
 */
export function isReminderDueOnDate(
  def: Pick<ReminderDefinition, 'scheduleType' | 'onceDate' | 'monthlyDayRule' | 'days' | 'respectHolidays'>,
  dateStr: string,
  monthHolidays: Set<string> = new Set(),
): boolean {
  if (!isValidOnceDate(dateStr)) return false;
  const scheduleType: ReminderScheduleType = def.scheduleType ?? 'weekly';

  if (scheduleType === 'once') {
    return def.onceDate === dateStr;
  }

  const [year, month, dayOfMonth] = dateStr.split('-').map(Number);
  const dow = utcDayOfWeek(year, month, dayOfMonth);

  if (scheduleType === 'weekly') {
    try {
      const days = JSON.parse(def.days) as number[];
      return Array.isArray(days) && days.includes(dow);
    } catch {
      return false;
    }
  }

  // scheduleType === 'monthly'
  const rule = def.monthlyDayRule;
  if (!rule || !isValidMonthlyDayRule(rule)) return false;

  const respectHolidays = def.respectHolidays !== false;
  const isWorkday = (d: number): boolean => {
    if (!isWeekday(utcDayOfWeek(year, month, d))) return false;
    if (respectHolidays && monthHolidays.has(formatDate(year, month, d))) return false;
    return true;
  };

  if (rule === 'first_workday') {
    const total = daysInMonth(year, month);
    for (let d = 1; d <= total; d += 1) {
      if (isWorkday(d)) return d === dayOfMonth;
    }
    return false;
  }

  if (rule === 'last_workday') {
    const total = daysInMonth(year, month);
    for (let d = total; d >= 1; d -= 1) {
      if (isWorkday(d)) return d === dayOfMonth;
    }
    return false;
  }

  return Number(rule) === dayOfMonth;
}

export type EffectiveReminderPolicy = {
  ackMode: ReminderAckMode;
  ackKeywords: string[];
  followupStrategy: ReminderFollowupStrategy;
  followupIntervalMinutes: number;
  followupIntervals: number[];
  maxFollowups: number;
  followupTemplate: string;
  confirmedTemplate: string;
  respectHolidays: boolean;
  respectWorkingDays: boolean;
  respectMute: boolean;
};

export type ReminderPolicySettings = Pick<
  OperationalSettings,
  | 'schedules.defaultAckMode'
  | 'schedules.defaultAckKeywords'
  | 'schedules.defaultFollowupStrategy'
  | 'schedules.defaultFollowupIntervalMinutes'
  | 'schedules.defaultFollowupIntervals'
  | 'schedules.defaultMaxFollowups'
  | 'schedules.defaultFollowupTemplate'
  | 'schedules.defaultConfirmedTemplate'
>;

export function resolveEffectiveReminderPolicy(
  def: ReminderDefinition,
  ops: Partial<ReminderPolicySettings>,
): EffectiveReminderPolicy {
  const ackMode: ReminderAckMode = def.ackMode ?? ops['schedules.defaultAckMode'] ?? 'any_reply';
  const ackKeywords =
    def.ackKeywords && def.ackKeywords.length > 0
      ? def.ackKeywords
      : (ops['schedules.defaultAckKeywords'] ?? ['sudah', 'siap', 'ok', 'selesai', '1']);

  const rawStrategy: ReminderFollowupStrategy =
    def.followupStrategy ?? ops['schedules.defaultFollowupStrategy'] ?? 'progressive';
  // One-way informational reminders (`ackMode === 'none'`) never schedule follow-ups.
  const followupStrategy: ReminderFollowupStrategy = ackMode === 'none' ? 'none' : rawStrategy;

  const followupIntervalMinutes =
    def.followupIntervalMinutes ?? ops['schedules.defaultFollowupIntervalMinutes'] ?? 15;
  const followupIntervals =
    def.followupIntervals && def.followupIntervals.length > 0
      ? def.followupIntervals
      : (ops['schedules.defaultFollowupIntervals'] ?? [...defaults.FIBONACCI_INTERVALS]);

  const baseMax = def.maxFollowups ?? ops['schedules.defaultMaxFollowups'] ?? 1;
  const maxFollowups =
    ackMode === 'none' || followupStrategy === 'none' ? 0 : Math.max(0, baseMax);

  const followupTemplate =
    def.followupTemplate?.trim()
    || ops['schedules.defaultFollowupTemplate']
    || defaults.MESSAGES.FOLLOWUP_TIER1;
  const confirmedTemplate =
    def.confirmedTemplate?.trim()
    || ops['schedules.defaultConfirmedTemplate']
    || defaults.MESSAGES.CONFIRMED;

  return {
    ackMode,
    ackKeywords,
    followupStrategy,
    followupIntervalMinutes,
    followupIntervals,
    maxFollowups,
    followupTemplate,
    confirmedTemplate,
    respectHolidays: def.respectHolidays !== false,
    respectWorkingDays: def.respectWorkingDays !== false,
    respectMute: def.respectMute !== false,
  };
}

/**
 * Computes the next follow-up delay in minutes given `sentCount` (0 after initial send, 1 after
 * first follow-up, etc.). Returns `null` when follow-ups are disabled.
 */
export function computeFollowupDelayMinutes(
  strategy: ReminderFollowupStrategy,
  sentCount: number,
  opts: { intervalMinutes?: number; intervals?: number[] } = {},
): number | null {
  if (strategy === 'none') return null;
  if (strategy === 'periodic') {
    const minutes = opts.intervalMinutes ?? 15;
    return Math.max(1, minutes);
  }
  const list =
    opts.intervals && opts.intervals.length > 0
      ? opts.intervals
      : defaults.FIBONACCI_INTERVALS;
  const idx = Math.min(Math.max(0, sentCount), list.length - 1);
  return Math.max(1, list[idx]!);
}

/**
 * Checks whether an inbound WhatsApp message body satisfies a reminder's Acknowledgement mode.
 * Commands (`#...`) never count as acknowledgements.
 */
export function matchesAcknowledgement(
  body: string,
  ackMode: ReminderAckMode,
  keywords: string[] = [],
): boolean {
  const trimmed = body.trim();
  if (trimmed.length === 0 || trimmed.startsWith('#')) return false;
  if (ackMode === 'none') return false;
  if (ackMode === 'any_reply') return true;
  const normalized = trimmed.toLowerCase();
  return keywords.some((kw) => kw.trim().toLowerCase() === normalized);
}

export function renderReminderTemplate(
  template: string,
  vars: {
    title?: string;
    name?: string;
    time?: string;
    count?: number;
    max?: number;
    maxpengingat?: number;
  },
): string {
  const title = vars.title ?? '';
  let out = template;
  if (vars.title !== undefined) {
    out = out.replace(/\{title\}/g, title).replace(/\{type\}/g, title);
  }
  if (vars.name !== undefined) {
    out = out.replace(/\{name\}/g, vars.name);
  }
  if (vars.time !== undefined) {
    out = out.replace(/\{time\}/g, vars.time);
  }
  if (vars.count !== undefined) {
    out = out.replace(/\{count\}/g, String(vars.count));
  }
  if (vars.max !== undefined) {
    out = out.replace(/\{max\}/g, String(vars.max));
  }
  if (vars.maxpengingat !== undefined) {
    out = out.replace(/\{maxpengingat\}/g, String(vars.maxpengingat));
  }
  return out;
}
