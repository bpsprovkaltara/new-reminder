import { env } from '../config/env';
import { assertPublicHttpUrl, CallbackDnsUnavailableError, UnsafeCallbackUrlError } from './notification-webhook.service';

/**
 * Registry of Live Operational Settings: the only keys the Web Admin Settings API can read or write.
 * Infrastructure and bootstrap secrets (database/Redis URLs, JWT secrets, Menara API key, WhatsApp
 * session credentials, proxy trust) are deliberately absent: an unregistered key is rejected, so a
 * secret can never be accepted or returned through this surface.
 *
 * To add a setting: add one entry to {@link SETTING_DEFS}. Defaults fall back to environment values
 * so an untouched database behaves exactly as the environment-only deployment did.
 */

export class SettingValidationError extends Error {
  constructor(
    public readonly key: string,
    public readonly reason: string,
  ) {
    super(`invalid setting ${key}: ${reason}`);
    this.name = 'SettingValidationError';
  }
}

export type SettingDef<V> = {
  /** Section of the Web Admin Settings page that owns the key. */
  group: string;
  default: () => V;
  /** Validates untrusted input and returns the normalized value; throws {@link SettingValidationError}. */
  parse: (key: string, input: unknown) => V;
  /**
   * Secret-bearing values (webhook URLs may carry tokens). Never returned by the API (only a
   * configured flag and a redacted hint) and never written to the audit log.
   */
  secret?: boolean;
  /** Extra check that needs I/O (for example the SSRF guard); runs before anything is saved. */
  validateAsync?: (key: string, value: V) => Promise<void>;
  /** Redacted, display-safe description of a secret value. */
  describe?: (value: V) => string;
};

function enumDef<T extends string>(group: string, values: readonly T[], fallback: () => T): SettingDef<T> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (typeof input !== 'string' || !(values as readonly string[]).includes(input)) {
        throw new SettingValidationError(key, `must be one of ${values.join(', ')}`);
      }
      return input as T;
    },
  };
}

function boolDef(group: string, fallback: () => boolean): SettingDef<boolean> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (typeof input !== 'boolean') throw new SettingValidationError(key, 'must be a boolean');
      return input;
    },
  };
}

function stringDef(group: string, minLen: number, maxLen: number, fallback: () => string): SettingDef<string> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (typeof input !== 'string') throw new SettingValidationError(key, 'must be a string');
      const trimmed = input.trim();
      if (trimmed.length < minLen || trimmed.length > maxLen) {
        throw new SettingValidationError(key, `must be between ${minLen} and ${maxLen} characters`);
      }
      return trimmed;
    },
  };
}

function intDef(group: string, min: number, max: number, fallback: () => number): SettingDef<number> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (typeof input !== 'number' || !Number.isInteger(input) || input < min || input > max) {
        throw new SettingValidationError(key, `must be an integer between ${min} and ${max}`);
      }
      return input;
    },
  };
}

function stringArrayDef(
  group: string,
  maxItems: number,
  maxItemLen: number,
  fallback: () => string[],
): SettingDef<string[]> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (!Array.isArray(input)) {
        throw new SettingValidationError(key, 'must be an array of strings');
      }
      if (input.length > maxItems) {
        throw new SettingValidationError(key, `must contain at most ${maxItems} items`);
      }
      const out: string[] = [];
      for (const item of input) {
        if (typeof item !== 'string') {
          throw new SettingValidationError(key, 'every item must be a string');
        }
        const trimmed = item.trim();
        if (trimmed.length === 0 || trimmed.length > maxItemLen) {
          throw new SettingValidationError(key, `each item must be 1..${maxItemLen} characters`);
        }
        out.push(trimmed);
      }
      return out;
    },
  };
}

function intArrayDef(
  group: string,
  min: number,
  max: number,
  maxItems: number,
  fallback: () => number[],
): SettingDef<number[]> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (!Array.isArray(input) || input.length === 0 || input.length > maxItems) {
        throw new SettingValidationError(key, `must be a non-empty array of 1..${maxItems} integers`);
      }
      const out: number[] = [];
      for (const item of input) {
        if (typeof item !== 'number' || !Number.isInteger(item) || item < min || item > max) {
          throw new SettingValidationError(key, `every item must be an integer between ${min} and ${max}`);
        }
        out.push(item);
      }
      return out;
    },
  };
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function timeDef(group: string, fallback: () => string): SettingDef<string> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (typeof input !== 'string' || !TIME_RE.test(input)) {
        throw new SettingValidationError(key, 'must be a time in HH:MM (24 hours)');
      }
      return input;
    },
  };
}

function hhmm(hour: number, minute: number): string {
  const h = Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 0;
  const m = Number.isInteger(minute) && minute >= 0 && minute <= 59 ? minute : 0;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** Optional operator URL: empty string means "not configured". Guarded against SSRF on write and on use. */
function optionalUrlDef(group: string, fallback: () => string): SettingDef<string> {
  return {
    group,
    default: fallback,
    secret: true,
    parse: (key, input) => {
      if (input === null || input === undefined) return '';
      if (typeof input !== 'string') throw new SettingValidationError(key, 'must be a string');
      const trimmed = input.trim();
      if (trimmed.length > 2048) throw new SettingValidationError(key, 'is too long');
      return trimmed;
    },
    validateAsync: async (key, value) => {
      if (!value) return;
      try {
        await assertPublicHttpUrl(value, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
      } catch (error) {
        if (error instanceof UnsafeCallbackUrlError) throw new SettingValidationError(key, `unsafe_url:${error.reason}`);
        if (error instanceof CallbackDnsUnavailableError) throw new SettingValidationError(key, 'dns_unavailable');
        throw error;
      }
    },
    describe: (value) => {
      if (!value) return '';
      try {
        return `${new URL(value).origin}/…`;
      } catch {
        return '…';
      }
    },
  };
}

/** Non-secret public HTTP(S) URL setting, guarded against SSRF on write. */
function publicUrlDef(group: string, fallback: () => string): SettingDef<string> {
  return {
    group,
    default: fallback,
    parse: (key, input) => {
      if (typeof input !== 'string') throw new SettingValidationError(key, 'must be a string');
      const trimmed = input.trim();
      if (trimmed.length === 0) throw new SettingValidationError(key, 'must not be empty');
      if (trimmed.length > 2048) throw new SettingValidationError(key, 'is too long');
      return trimmed;
    },
    validateAsync: async (key, value) => {
      try {
        await assertPublicHttpUrl(value, env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS);
      } catch (error) {
        if (error instanceof UnsafeCallbackUrlError) throw new SettingValidationError(key, `unsafe_url:${error.reason}`);
        if (error instanceof CallbackDnsUnavailableError) throw new SettingValidationError(key, 'dns_unavailable');
        throw error;
      }
    },
  };
}

export const SETTING_DEFS = {
  // --- Bot Health & Admin Alerts ---
  /** `off` | `daily` at `reportTime` | `interval_hours` every `reportIntervalHours` hours from 00:00. */
  'botHealth.reportMode': enumDef('botHealth', ['off', 'daily', 'interval_hours'] as const, () => 'daily' as const),
  'botHealth.reportTime': timeDef('botHealth', () => hhmm(env.HEALTH_REPORT_HOUR, env.HEALTH_REPORT_MINUTE)),
  'botHealth.reportIntervalHours': intDef('botHealth', 1, 24, () => 6),
  /** Outage length before a recovery notice is sent to admins; 0 disables recovery notices. */
  'botHealth.minOutageMinutes': intDef('botHealth', 0, 1440, () => 30),
  'botHealth.failureAlertCooldownMinutes': intDef('botHealth', 0, 1440, () =>
    Math.max(0, Math.ceil(env.FAILURE_ALERT_COOLDOWN_MS / 60_000)),
  ),
  'botHealth.alertWebhookUrl': optionalUrlDef('botHealth', () => env.ALERT_WEBHOOK_URL.trim()),
  // --- External Synchronization ---
  'externalSync.holidaySyncEnabled': boolDef('externalSync', () => env.HOLIDAY_SYNC_ENABLED),
  'externalSync.holidaySyncTime': timeDef('externalSync', () => hhmm(env.HOLIDAY_SYNC_HOUR, env.HOLIDAY_SYNC_MINUTE)),
  'externalSync.holidayApiUrl': publicUrlDef('externalSync', () => env.HOLIDAY_API_URL.trim()),
  'externalSync.menaraAuthorityEnabled': boolDef('externalSync', () => true),
  'externalSync.menaraSyncIntervalMinutes': intDef('externalSync', 1, 1440, () => env.MENARA_SYNC_INTERVAL_MINUTES),
  // --- Schedules & Mute Policy ---
  /** Self-service `#cuti` approval policy: `auto_approve` (default) or `admin_approval`. */
  'schedules.muteApprovalPolicy': enumDef('schedules', ['auto_approve', 'admin_approval'] as const, () => 'auto_approve' as const),
  /** Max duration (days) allowed for employee self-service `#cuti` Mute windows. */
  'schedules.maxSelfServiceMuteDays': intDef('schedules', 1, 90, () => 14),
  /** Reminder SLA window (minutes) measured from wave release time. */
  'schedules.reminderSlaMinutes': intDef('schedules', 1, 1440, () => env.REMINDER_SLA_MINUTES),
  /** Global default acknowledgement mode for reminders that do not override it. */
  'schedules.defaultAckMode': enumDef('schedules', ['any_reply', 'keyword', 'none'] as const, () => 'any_reply' as const),
  /** Global default keywords used when acknowledgement mode is `keyword`. */
  'schedules.defaultAckKeywords': stringArrayDef('schedules', 20, 40, () => ['sudah', 'siap', 'ok', 'selesai', '1']),
  /** Global default follow-up strategy (`none` | `periodic` | `progressive`). */
  'schedules.defaultFollowupStrategy': enumDef('schedules', ['none', 'periodic', 'progressive'] as const, () => 'progressive' as const),
  /** Global default periodic follow-up interval in minutes. */
  'schedules.defaultFollowupIntervalMinutes': intDef('schedules', 1, 1440, () => 15),
  /** Global default progressive follow-up delays in minutes (e.g. Fibonacci). */
  'schedules.defaultFollowupIntervals': intArrayDef('schedules', 1, 1440, 20, () => [5, 8, 13, 21]),
  /** Global default maximum follow-up count. */
  'schedules.defaultMaxFollowups': intDef('schedules', 0, 20, () => 3),
  /** Global attendance-neutral follow-up template (`{count}`, `{max}`, `{title}`, `{name}`). */
  'schedules.defaultFollowupTemplate': stringDef(
    'schedules',
    1,
    1000,
    () =>
      '⏰ *[{count}/{max}]* Pengingat *{title}* — Halo *{name}*, mohon segera ditindaklanjuti. Balas pesan ini jika sudah selesai.',
  ),
  /** Global attendance-neutral confirmation template (`{title}`, `{name}`, `{time}`). */
  'schedules.defaultConfirmedTemplate': stringDef(
    'schedules',
    1,
    1000,
    () => '✅ *{title}* telah dikonfirmasi · Terima kasih, *{name}*!',
  ),
  // --- Personal Reminders & Trust Gate ---
  /** Enable or disable employee self-service Personal reminders (#ingatkan). */
  'personalReminders.enabled': boolDef('trustGate', () => true),
  /** Maximum active Personal reminders per Verified contact employee. */
  'personalReminders.maxActivePerUser': intDef('trustGate', 1, 50, () => 5),
  /** Maximum Follow-ups allowed per Personal reminder. */
  'personalReminders.maxFollowups': intDef('trustGate', 0, 10, () => 2),
  /** Consecutive completely unanswered occurrences before auto-pausing a Personal reminder. */
  'personalReminders.unansweredAutoPauseThreshold': intDef('trustGate', 1, 20, () => 3),
  'trustGate.vcardDisplayName': stringDef('trustGate', 1, 80, () => 'BPS Reminder Bot'),
  'trustGate.vcardOrg': stringDef('trustGate', 0, 80, () => 'Badan Pusat Statistik'),
  /** Concise activation footer appended to transactional Notifications sent to Cold contacts. */
  'trustGate.coldContactFooter': stringDef(
    'trustGate',
    0,
    500,
    () =>
      'Simpan nomor ini dan balas pesan ini sekali agar pengingat & layanan WhatsApp aktif penuh.',
  ),
  // --- Application Profiles & Gateway ---
  'gateway.notificationSlaMinutes': intDef('gateway', 1, 1440, () => env.NOTIFY_SLA_MINUTES),
  'gateway.maxMessageLength': intDef('gateway', 100, 4096, () => env.NOTIFY_MESSAGE_MAX_LENGTH),
  'gateway.webhookMaxAttempts': intDef('gateway', 1, 20, () => env.NOTIFY_WEBHOOK_MAX_ATTEMPTS),
  // --- Anti-Ban & Wave Pool ---
  /** Max recipients assigned to each 5-minute wave window. */
  'antiBan.waveCapacity': intDef('antiBan', 1, 200, () => 20),
  /** Global outbound inter-message minimum delay (ms) for wave/normal traffic. */
  'antiBan.globalMinDelayMs': intDef('antiBan', 0, 60_000, () => 4_000),
  /** Global outbound inter-message maximum delay (ms) for wave/normal traffic. */
  'antiBan.globalMaxDelayMs': intDef('antiBan', 0, 120_000, () => 8_000),
  /** Per-number default spacing floor (ms). */
  'antiBan.perPhoneMinMs': intDef('antiBan', 0, 60_000, () => env.THROTTLE_MIN_MS),
  /** Per-number default spacing jitter (ms). */
  'antiBan.perPhoneJitterMs': intDef('antiBan', 0, 60_000, () => env.THROTTLE_JITTER_MS),
  /** Per-number trusted (Verified contact) spacing floor (ms). */
  'antiBan.perPhoneTrustedMinMs': intDef('antiBan', 0, 60_000, () => env.THROTTLE_MIN_MS_TRUSTED),
  /** Per-number trusted (Verified contact) spacing jitter (ms). */
  'antiBan.perPhoneTrustedJitterMs': intDef('antiBan', 0, 60_000, () => env.THROTTLE_JITTER_MS_TRUSTED),
  /** Hard cap on recipients per #broadcast blast. */
  'antiBan.blastMaxRecipients': intDef('antiBan', 1, 1000, () => env.BLAST_MAX_RECIPIENTS),
  /** Skip Cold contacts during #broadcast blasts. */
  'antiBan.blastSkipColdContacts': boolDef('antiBan', () => env.BLAST_SKIP_COLD_CONTACTS),
  /** TTL (hours) for blocking outreach after WhatsApp ack error 463. */
  'antiBan.reachoutBlockTtlHours': intDef('antiBan', 1, 720, () =>
    Math.max(1, Math.round(env.REACHOUT_BLOCK_TTL_MS / 3_600_000)),
  ),
} satisfies Record<string, { group: string; default: () => unknown; parse: (key: string, input: unknown) => unknown }>;

export type SettingKey = keyof typeof SETTING_DEFS;
export type SettingValue<K extends SettingKey> = ReturnType<(typeof SETTING_DEFS)[K]['default']>;
export type OperationalSettings = { [K in SettingKey]: SettingValue<K> };

export function isSettingKey(key: string): key is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_DEFS, key);
}

export function settingDef(key: SettingKey): SettingDef<unknown> {
  return SETTING_DEFS[key] as unknown as SettingDef<unknown>;
}

export function defaultSettings(): OperationalSettings {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(SETTING_DEFS) as SettingKey[]) out[key] = settingDef(key).default();
  return out as OperationalSettings;
}
