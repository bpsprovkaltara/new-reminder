// setupFiles of the Vitest `unit` project: unit tests get no database and no
// Redis. Both URLs point at a closed local port, so a DB or Redis test misfiled
// as unit fails instead of passing, and dotenv can never load the dev `.env`
// values (it does not override keys that are already set).
process.env.DATABASE_URL = 'postgresql://unit:unit@127.0.0.1:1/unit_no_db_test';
process.env.REDIS_URL = 'redis://127.0.0.1:1/15';
process.env.REDIS_KEY_PREFIX = 'unit:';
// Test-only placeholder: env.ts validation needs a 32+ char secret at import.
process.env.WEB_JWT_ACCESS_SECRET ??= 'unit-only-test-secret-not-used-in-production-0';
// Tests must exercise the SSRF guard; do not inherit operator .env bypass.
process.env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS = 'false';
// Default monolith role; files that need another role hoist it before importing env.
process.env.REMINDER_ROLE = 'all';
// Unit tests must not inherit operator .env outbound spacing.
process.env.OUTBOUND_MIN_DELAY_MS = '0';
process.env.OUTBOUND_JITTER_MS = '0';
// Isolate admin phone configuration from any local developer `.env`.
process.env.PRIMARY_ADMIN = '';
process.env.ADMIN_NUMBERS = '';
