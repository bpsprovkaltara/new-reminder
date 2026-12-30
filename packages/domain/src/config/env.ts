import dotenv from 'dotenv';

dotenv.config();

function toInt(value: string | undefined, fallback: number, name = 'value'): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value.trim());
  if (!Number.isInteger(parsed)) {
    throw new Error(`${name} must be an integer, got "${value}"`);
  }
  return parsed;
}

function toBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  const v = value.toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return fallback;
}

/** Coolify's Traefik reaches the app over the Docker network (private addresses). */
const DEFAULT_TRUSTED_PROXIES = 'loopback,uniquelocal';

/**
 * The proxy addresses to trust, never every hop nor a hop count: both let a direct client
 * pick its IP via a forged X-Forwarded-For, defeating IP rate limits. Unset/`true` → private
 * networks, `false`/`0` → off, otherwise a comma list of IP/CIDR or range names (`loopback`, ...).
 */
function toTrustProxy(value: string | undefined): string | false {
  const v = value?.trim().toLowerCase();
  if (!v || v === 'true' || v === 'yes') return DEFAULT_TRUSTED_PROXIES;
  if (v === 'false' || v === 'no' || v === '0') return false;
  if (/^\d+$/.test(v)) {
    throw new Error(
      `WEB_TRUST_PROXY no longer accepts a hop count ("${value}"); use true, false or proxy IP/CIDR`,
    );
  }
  return v;
}

/** A typo stops the start: guessing would either lock admins out or leave password login open. */
function toPasswordLogin(value: string | undefined): 'true' | 'emergency_only' {
  const v = value?.trim().toLowerCase() || 'true';
  if (v !== 'true' && v !== 'emergency_only') {
    throw new Error(`ACCOUNTS_ALLOW_PASSWORD_LOGIN must be true or emergency_only, got "${value}"`);
  }
  return v;
}

export const env = {
  NODE_ENV: process.env.NODE_ENV ?? 'development',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  SERVICE_NAME: process.env.SERVICE_NAME ?? 'reminder',
  PORT: toInt(process.env.PORT, 3000, 'PORT'),
  HEALTH_BIND: process.env.HEALTH_BIND ?? '0.0.0.0',
  HEALTH_TOKEN: process.env.HEALTH_TOKEN ?? '',
  BAILEYS_AUTH_DIR: process.env.BAILEYS_AUTH_DIR ?? '.baileys_auth',
  BAILEYS_SESSION_ID: process.env.BAILEYS_SESSION_ID ?? 'default',
  BAILEYS_PRINT_QR_IN_TERMINAL:
    process.env.BAILEYS_PRINT_QR_IN_TERMINAL !== 'false',
  BAILEYS_PAIRING_CODE: toBool(process.env.BAILEYS_PAIRING_CODE, false),
  BAILEYS_PAIRING_PHONE: process.env.BAILEYS_PAIRING_PHONE ?? '',
  SEND_MESSAGE_MAX_RETRIES: toInt(process.env.SEND_MESSAGE_MAX_RETRIES, 3, 'SEND_MESSAGE_MAX_RETRIES'),
  SEND_MESSAGE_RETRY_BASE_MS: toInt(process.env.SEND_MESSAGE_RETRY_BASE_MS, 1000, 'SEND_MESSAGE_RETRY_BASE_MS'),
  OUTBOUND_CONCURRENCY: toInt(process.env.OUTBOUND_CONCURRENCY, 2, 'OUTBOUND_CONCURRENCY'),
  OUTBOUND_MIN_DELAY_MS: toInt(process.env.OUTBOUND_MIN_DELAY_MS, 250, 'OUTBOUND_MIN_DELAY_MS'),
  OUTBOUND_JITTER_MS: toInt(process.env.OUTBOUND_JITTER_MS, 250, 'OUTBOUND_JITTER_MS'),
  HEALTH_REPORT_HOUR: toInt(process.env.HEALTH_REPORT_HOUR, 6, 'HEALTH_REPORT_HOUR'),
  HEALTH_REPORT_MINUTE: toInt(process.env.HEALTH_REPORT_MINUTE, 0, 'HEALTH_REPORT_MINUTE'),
  HOLIDAY_SYNC_ENABLED: toBool(process.env.HOLIDAY_SYNC_ENABLED, false),
  HOLIDAY_SYNC_HOUR: toInt(process.env.HOLIDAY_SYNC_HOUR, 3, 'HOLIDAY_SYNC_HOUR'),
  HOLIDAY_SYNC_MINUTE: toInt(process.env.HOLIDAY_SYNC_MINUTE, 0, 'HOLIDAY_SYNC_MINUTE'),
  HOLIDAY_API_URL: process.env.HOLIDAY_API_URL ?? 'https://libur.deno.dev/api',
  HOLIDAY_API_TIMEOUT_MS: toInt(process.env.HOLIDAY_API_TIMEOUT_MS, 10_000, 'HOLIDAY_API_TIMEOUT_MS'),
  HOLIDAY_API_RETRY_MAX: toInt(process.env.HOLIDAY_API_RETRY_MAX, 3, 'HOLIDAY_API_RETRY_MAX'),
  HOLIDAY_API_RETRY_BASE_MS: toInt(process.env.HOLIDAY_API_RETRY_BASE_MS, 500, 'HOLIDAY_API_RETRY_BASE_MS'),
  HOLIDAY_SYNC_REQUIRE_ALL_YEARS: toBool(
    process.env.HOLIDAY_SYNC_REQUIRE_ALL_YEARS,
    true,
  ),
  HOLIDAY_SYNC_MAX_AGE_HOURS: toInt(process.env.HOLIDAY_SYNC_MAX_AGE_HOURS, 26, 'HOLIDAY_SYNC_MAX_AGE_HOURS'),
  /** Menara pegawai sync (scheduler role). Disabled unless both URL and key are set. */
  MENARA_BASE_URL: process.env.MENARA_BASE_URL ?? '',
  MENARA_API_KEY: process.env.MENARA_API_KEY ?? '',
  MENARA_API_TIMEOUT_MS: toInt(process.env.MENARA_API_TIMEOUT_MS, 15_000, 'MENARA_API_TIMEOUT_MS'),
  MENARA_SYNC_INTERVAL_MINUTES: toInt(process.env.MENARA_SYNC_INTERVAL_MINUTES, 10, 'MENARA_SYNC_INTERVAL_MINUTES'),
  PRIMARY_ADMIN: process.env.PRIMARY_ADMIN ?? '',
  BOT_PHONE: process.env.BOT_PHONE ?? '',
  DATABASE_URL: process.env.DATABASE_URL ?? '',
  REDIS_URL: process.env.REDIS_URL ?? '',
  /** Prefix all Redis keys and BullMQ queues (tests: `<slug>:`); empty in production. */
  REDIS_KEY_PREFIX: process.env.REDIS_KEY_PREFIX ?? '',
  THROTTLE_PROFILE: process.env.THROTTLE_PROFILE ?? 'default',
  THROTTLE_MIN_MS: toInt(process.env.THROTTLE_MIN_MS, 3000, 'THROTTLE_MIN_MS'),
  THROTTLE_JITTER_MS: toInt(process.env.THROTTLE_JITTER_MS, 2000, 'THROTTLE_JITTER_MS'),
  THROTTLE_MIN_MS_TRUSTED: toInt(process.env.THROTTLE_MIN_MS_TRUSTED, 1000, 'THROTTLE_MIN_MS_TRUSTED'),
  THROTTLE_JITTER_MS_TRUSTED: toInt(process.env.THROTTLE_JITTER_MS_TRUSTED, 500, 'THROTTLE_JITTER_MS_TRUSTED'),
  REMINDER_SLA_MINUTES: toInt(process.env.REMINDER_SLA_MINUTES, 15, 'REMINDER_SLA_MINUTES'),
  NOTIFY_SLA_MINUTES: toInt(process.env.NOTIFY_SLA_MINUTES, 15, 'NOTIFY_SLA_MINUTES'),
  NOTIFY_WEBHOOK_SECRET: process.env.NOTIFY_WEBHOOK_SECRET ?? '',
  WEBHOOK_SECRET_ENCRYPTION_KEY: process.env.WEBHOOK_SECRET_ENCRYPTION_KEY ?? '',
  NOTIFY_WEBHOOK_MAX_ATTEMPTS: toInt(process.env.NOTIFY_WEBHOOK_MAX_ATTEMPTS, 5, 'NOTIFY_WEBHOOK_MAX_ATTEMPTS'),
  NOTIFY_MESSAGE_MAX_LENGTH: toInt(process.env.NOTIFY_MESSAGE_MAX_LENGTH, 4096, 'NOTIFY_MESSAGE_MAX_LENGTH'),
  NOTIFY_DEFAULT_CALLBACK_URL: process.env.NOTIFY_DEFAULT_CALLBACK_URL ?? '',
  NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS: toBool(
    process.env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS,
    false,
  ),
  ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL ?? '',
  /** TTL (ms) for blocking outreach to a phone that received a 463 ack. Default 24 h. */
  REACHOUT_BLOCK_TTL_MS: toInt(process.env.REACHOUT_BLOCK_TTL_MS, 24 * 60 * 60 * 1000, 'REACHOUT_BLOCK_TTL_MS'),
  /** Cooldown (ms) between WhatsApp alerts to admins for delivery failures. Default 10 min. */
  FAILURE_ALERT_COOLDOWN_MS: toInt(process.env.FAILURE_ALERT_COOLDOWN_MS, 600_000, 'FAILURE_ALERT_COOLDOWN_MS'),
  /** --- Blast / broadcast anti-ban settings --- */
  /** Hard cap on the number of recipients per #broadcast invocation. */
  BLAST_MAX_RECIPIENTS: toInt(process.env.BLAST_MAX_RECIPIENTS, 100, 'BLAST_MAX_RECIPIENTS'),
  /** When true, skip users who have never interacted with the bot (cold contacts are the #1 trigger for error 463). */
  BLAST_SKIP_COLD_CONTACTS: toBool(process.env.BLAST_SKIP_COLD_CONTACTS, true),
  /** `all` = monolith (dev). `scheduler` = enqueue only + HTTP. `worker` = Baileys + queue consumer. `web` = dashboard + public API. */
  REMINDER_ROLE: ((): 'all' | 'scheduler' | 'worker' | 'web' => {
    const r = (process.env.REMINDER_ROLE ?? 'all').toLowerCase();
    if (r === 'scheduler' || r === 'worker' || r === 'web') return r;
    return 'all';
  })(),
  /** JWT + dashboard (required when REMINDER_ROLE=web) */
  ACCOUNTS_SSO_ENABLED: process.env.ACCOUNTS_SSO_ENABLED === 'true',
  ACCOUNTS_URL: process.env.ACCOUNTS_URL ?? '',
  ACCOUNTS_CLIENT_ID: process.env.ACCOUNTS_CLIENT_ID ?? '',
  ACCOUNTS_CLIENT_SECRET: process.env.ACCOUNTS_CLIENT_SECRET ?? '',
  WEB_PUBLIC_URL: process.env.WEB_PUBLIC_URL ?? '',
  ACCOUNTS_ALLOW_PASSWORD_LOGIN: toPasswordLogin(process.env.ACCOUNTS_ALLOW_PASSWORD_LOGIN),
  WEB_JWT_ACCESS_SECRET: process.env.WEB_JWT_ACCESS_SECRET ?? '',
  WEB_ACCESS_TOKEN_TTL_SECONDS: toInt(process.env.WEB_ACCESS_TOKEN_TTL_SECONDS, 900, 'WEB_ACCESS_TOKEN_TTL_SECONDS'),
  WEB_REFRESH_TOKEN_TTL_SECONDS: toInt(process.env.WEB_REFRESH_TOKEN_TTL_SECONDS, 60 * 60 * 24 * 7, 'WEB_REFRESH_TOKEN_TTL_SECONDS'),
  WEB_DASHBOARD_STATIC_DIR: process.env.WEB_DASHBOARD_STATIC_DIR ?? '',
  WEB_COOKIE_SECURE: toBool(
    process.env.WEB_COOKIE_SECURE,
    process.env.NODE_ENV === 'production',
  ),
  /** Reverse-proxy addresses to trust for the client IP (rate limiting); false when exposed directly. */
  WEB_TRUST_PROXY: toTrustProxy(process.env.WEB_TRUST_PROXY),
  WEB_LOGIN_RATE_MAX: toInt(process.env.WEB_LOGIN_RATE_MAX, 20, 'WEB_LOGIN_RATE_MAX'),
  WEB_LOGIN_RATE_TIME_WINDOW_MS: toInt(process.env.WEB_LOGIN_RATE_TIME_WINDOW_MS, 60_000, 'WEB_LOGIN_RATE_TIME_WINDOW_MS'),
  /** Global default rate limit applied to all /api/v1 routes (login keeps its own stricter limit above). */
  WEB_RATE_LIMIT_MAX: toInt(process.env.WEB_RATE_LIMIT_MAX, 300, 'WEB_RATE_LIMIT_MAX'),
  WEB_RATE_LIMIT_TIME_WINDOW_MS: toInt(process.env.WEB_RATE_LIMIT_TIME_WINDOW_MS, 60_000, 'WEB_RATE_LIMIT_TIME_WINDOW_MS'),
  SENTRY_DSN_WEB: process.env.SENTRY_DSN_WEB ?? '',
  WORKER_HEALTH_URL:
    process.env.WORKER_HEALTH_URL ?? 'http://reminder-worker:3000',
} as const;

export const _test = { toInt, toTrustProxy, toPasswordLogin };
