import { env } from '../config/env';
import { logger as rootLogger } from '../logger';
import { metrics } from '../metrics';
import { getPrisma } from '../infra/prisma';
import * as db from '../db/database';
import * as settingsRepo from '../repositories/settings.repository';
import { operationalSettings } from './operational-settings.service';

const logger = rootLogger.child({ module: 'holiday-sync' });

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LAST_SUCCESS_KEY = 'holiday_sync_last_success_at';

export interface HolidaySyncResult {
  ok: boolean;
  years: number[];
  count: number;
  committed: boolean;
  errors: Array<{ year: number; message: string }>;
  durationMs: number;
}

interface RawHolidayItem {
  date?: unknown;
  /** Legacy libur.deno.dev field */
  summary?: unknown;
  /** Current libur.deno.dev field */
  name?: unknown;
  is_national_holiday?: unknown;
  [k: string]: unknown;
}

function parseHolidayName(item: RawHolidayItem): string {
  if (typeof item.name === 'string') return item.name.trim();
  if (typeof item.summary === 'string') return item.summary.trim();
  return '';
}

function isNationalHolidayItem(item: RawHolidayItem): boolean {
  if (typeof item.is_national_holiday === 'boolean') return item.is_national_holiday;
  return true;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599);
}

class FatalHolidayApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FatalHolidayApiError';
  }
}

async function fetchOnce(url: string, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchHolidaysForYear(year: number): Promise<Array<{ date: string; name: string }>> {
  let baseUrl = env.HOLIDAY_API_URL;
  try {
    const liveUrl = await operationalSettings.get('externalSync.holidayApiUrl');
    if (liveUrl && liveUrl.trim()) {
      baseUrl = liveUrl.trim();
    }
  } catch {
    // Fall back to environment default when settings store is unavailable.
  }
  const url = `${baseUrl}?year=${year}`;
  const maxAttempts = Math.max(1, env.HOLIDAY_API_RETRY_MAX);
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchOnce(url, env.HOLIDAY_API_TIMEOUT_MS);
      if (!res.ok) {
        if (isRetryableStatus(res.status) && attempt < maxAttempts) {
          const delay = env.HOLIDAY_API_RETRY_BASE_MS * Math.pow(3, attempt - 1);
          logger.warn({ year, status: res.status, attempt, delay }, 'retryable HTTP status, backing off');
          await sleep(delay);
          continue;
        }
        throw new FatalHolidayApiError(`HTTP ${res.status} ${res.statusText}`);
      }
      const data = (await res.json()) as unknown;
      if (!Array.isArray(data)) {
        throw new FatalHolidayApiError('response is not an array');
      }
      const rows: Array<{ date: string; name: string }> = [];
      let dropped = 0;
      for (const item of data as RawHolidayItem[]) {
        const date = typeof item?.date === 'string' ? item.date : '';
        const name = parseHolidayName(item);
        if (!DATE_RE.test(date) || !name || !isNationalHolidayItem(item)) {
          dropped += 1;
          continue;
        }
        rows.push({ date, name });
      }
      if (dropped > 0) {
        logger.warn({ year, dropped, kept: rows.length }, 'dropped invalid items in API response');
      }
      return rows;
    } catch (error) {
      lastErr = error;
      if (error instanceof FatalHolidayApiError) break;
      const retryable = attempt < maxAttempts;
      if (!retryable) break;
      const delay = env.HOLIDAY_API_RETRY_BASE_MS * Math.pow(3, attempt - 1);
      logger.warn(
        { year, attempt, delay, error: error instanceof Error ? error.message : String(error) },
        'fetch error, retrying',
      );
      await sleep(delay);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

export async function syncNationalHolidays(): Promise<HolidaySyncResult> {
  const endTimer = metrics.holidaySyncDuration.startTimer();
  const started = Date.now();
  const currentYear = new Date().getFullYear();
  const years = [currentYear, currentYear + 1];

  const settled = await Promise.allSettled(years.map((y) => fetchHolidaysForYear(y)));

  const errors: Array<{ year: number; message: string }> = [];
  const allRows: Array<{ date: string; name: string }> = [];
  let successYears = 0;
  settled.forEach((r, idx) => {
    const year = years[idx];
    if (r.status === 'fulfilled') {
      successYears += 1;
      allRows.push(...r.value);
    } else {
      errors.push({
        year,
        message: r.reason instanceof Error ? r.reason.message : String(r.reason),
      });
    }
  });

  const requireAll = env.HOLIDAY_SYNC_REQUIRE_ALL_YEARS;
  const canCommit = requireAll ? successYears === years.length : successYears > 0;

  let committed = false;
  if (canCommit && allRows.length > 0) {
    await db.replaceNationalHolidays(allRows);
    committed = true;
    const nowIso = new Date().toISOString();
    try {
      await settingsRepo.upsertSetting(getPrisma(), LAST_SUCCESS_KEY, nowIso);
    } catch (error) {
      logger.warn({ error }, 'failed to persist last_success_at');
    }
    metrics.holidaySyncLastSuccess.set(Math.floor(Date.now() / 1000));
    try {
      const counts = await db.countHolidays();
      metrics.holidayCount.labels('true').set(counts.national);
      metrics.holidayCount.labels('false').set(counts.manual);
    } catch (error) {
      logger.warn({ error }, 'failed to refresh holiday_count gauge');
    }
  }

  const ok = committed && errors.length === 0;
  endTimer();
  metrics.holidaySyncTotal.labels(ok ? 'success' : 'failure').inc();

  const result: HolidaySyncResult = {
    ok,
    years,
    count: allRows.length,
    committed,
    errors,
    durationMs: Date.now() - started,
  };

  if (ok) {
    logger.info(result, 'holiday sync success');
  } else if (committed) {
    logger.warn(result, 'holiday sync partial');
  } else {
    logger.error(result, 'holiday sync failed; existing data preserved');
  }

  return result;
}

export async function getLastSuccessAt(): Promise<Date | null> {
  try {
    const v = await settingsRepo.getSetting(getPrisma(), LAST_SUCCESS_KEY);
    if (!v) return null;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  } catch {
    return null;
  }
}

export async function syncIfStale(): Promise<HolidaySyncResult | null> {
  let enabled = env.HOLIDAY_SYNC_ENABLED;
  try {
    enabled = await operationalSettings.get('externalSync.holidaySyncEnabled');
  } catch {
    // Fall back to environment default when settings store is unavailable.
  }
  if (!enabled) return null;
  const last = await getLastSuccessAt();
  const ageHours = last ? (Date.now() - last.getTime()) / 3_600_000 : Number.POSITIVE_INFINITY;
  let needs = ageHours > env.HOLIDAY_SYNC_MAX_AGE_HOURS;
  if (!needs) {
    try {
      const counts = await db.countHolidays();
      if (counts.national === 0) needs = true;
    } catch (error) {
      logger.warn({ error }, 'failed to check holiday count for staleness');
    }
  }
  if (!needs) return null;
  logger.info({ ageHours: Number.isFinite(ageHours) ? ageHours : null }, 'data stale or empty, running sync');
  return syncNationalHolidays();
}
