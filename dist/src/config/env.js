"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.env = void 0;
const dotenv_1 = __importDefault(require("dotenv"));
dotenv_1.default.config();
function toInt(value, fallback) {
    if (!value)
        return fallback;
    const parsed = Number.parseInt(value, 10);
    return Number.isNaN(parsed) ? fallback : parsed;
}
exports.env = {
    NODE_ENV: process.env.NODE_ENV ?? 'development',
    LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
    SERVICE_NAME: process.env.SERVICE_NAME ?? 'reminder',
    PORT: toInt(process.env.PORT, 3000),
    HEALTH_BIND: process.env.HEALTH_BIND ?? '0.0.0.0',
    HEALTH_TOKEN: process.env.HEALTH_TOKEN ?? '',
    BAILEYS_AUTH_DIR: process.env.BAILEYS_AUTH_DIR ?? '.baileys_auth',
    BAILEYS_PRINT_QR_IN_TERMINAL: process.env.BAILEYS_PRINT_QR_IN_TERMINAL !== 'false',
    SEND_MESSAGE_MAX_RETRIES: toInt(process.env.SEND_MESSAGE_MAX_RETRIES, 3),
    SEND_MESSAGE_RETRY_BASE_MS: toInt(process.env.SEND_MESSAGE_RETRY_BASE_MS, 1000),
    OUTBOUND_CONCURRENCY: toInt(process.env.OUTBOUND_CONCURRENCY, 2),
    OUTBOUND_MIN_DELAY_MS: toInt(process.env.OUTBOUND_MIN_DELAY_MS, 250),
    OUTBOUND_JITTER_MS: toInt(process.env.OUTBOUND_JITTER_MS, 250),
    HEALTH_REPORT_HOUR: toInt(process.env.HEALTH_REPORT_HOUR, 6),
    HEALTH_REPORT_MINUTE: toInt(process.env.HEALTH_REPORT_MINUTE, 0),
    HOLIDAY_SYNC_ENABLED: process.env.HOLIDAY_SYNC_ENABLED !== 'false',
    HOLIDAY_SYNC_HOUR: toInt(process.env.HOLIDAY_SYNC_HOUR, 3),
    HOLIDAY_SYNC_MINUTE: toInt(process.env.HOLIDAY_SYNC_MINUTE, 0),
    PRIMARY_ADMIN: process.env.PRIMARY_ADMIN ?? '',
    BOT_PHONE: process.env.BOT_PHONE ?? '',
    DATABASE_URL: process.env.DATABASE_URL ?? '',
    REDIS_URL: process.env.REDIS_URL ?? '',
    THROTTLE_PROFILE: process.env.THROTTLE_PROFILE ?? 'default',
    THROTTLE_MIN_MS: toInt(process.env.THROTTLE_MIN_MS, 3000),
    THROTTLE_JITTER_MS: toInt(process.env.THROTTLE_JITTER_MS, 2000),
    THROTTLE_MIN_MS_TRUSTED: toInt(process.env.THROTTLE_MIN_MS_TRUSTED, 1000),
    THROTTLE_JITTER_MS_TRUSTED: toInt(process.env.THROTTLE_JITTER_MS_TRUSTED, 500),
    REMINDER_SLA_MINUTES: toInt(process.env.REMINDER_SLA_MINUTES, 15),
    ALERT_WEBHOOK_URL: process.env.ALERT_WEBHOOK_URL ?? '',
    /** `all` = monolith (dev). `scheduler` = enqueue only + HTTP. `worker` = Baileys + queue consumer. */
    REMINDER_ROLE: (() => {
        const r = (process.env.REMINDER_ROLE ?? 'all').toLowerCase();
        if (r === 'scheduler' || r === 'worker')
            return r;
        return 'all';
    })(),
};
