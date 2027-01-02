// setupFiles project Vitest `integration` (jalan di setiap worker sebelum file
// test): arahkan DB dan Redis ke milik worktree ini sebelum modul aplikasi
// membaca env (env.ts membaca saat import; dotenv tidak menimpa nilai yang
// sudah ada). DB run disiapkan test/support/global-setup.ts.
import {
  assertTestDatabaseUrl,
  databaseUrl,
  loadEnvTest,
  redisKeyPrefix,
  testDatabaseNames,
  testRedisUrl,
  testServerUrl,
  worktreeSlug,
} from './test-db';

loadEnvTest();
const slug = worktreeSlug();
const server = testServerUrl();
if (server) {
  process.env.DATABASE_URL_TEST = databaseUrl(server, testDatabaseNames(slug).run);
} else if (process.env.DATABASE_URL_TEST?.trim()) {
  assertTestDatabaseUrl(process.env.DATABASE_URL_TEST.trim());
}
// DATABASE_URL dari .env (DB dev) tidak boleh menang di proses test mana pun.
if (process.env.DATABASE_URL_TEST) process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
// Redis uji selalu DB 1–15 dengan prefix slug, juga untuk test yang hanya
// mengisi REDIS_URL placeholder: antrean worktree lain dan dev (DB 0) tak tersentuh.
process.env.REDIS_URL_TEST = testRedisUrl(process.env.REDIS_URL_TEST?.trim() || process.env.TEST_REDIS_URL?.trim() || undefined);
process.env.REDIS_URL = process.env.REDIS_URL_TEST;
process.env.REDIS_KEY_PREFIX = redisKeyPrefix(slug);
// Placeholder khusus test: validasi env.ts butuh secret 32+ karakter saat import.
process.env.WEB_JWT_ACCESS_SECRET ??= 'integration-only-test-secret-not-for-production';
// Tests must exercise the SSRF guard; do not inherit operator .env bypass.
process.env.NOTIFY_WEBHOOK_ALLOW_PRIVATE_IPS = 'false';
// In-process WA snapshot (`REMINDER_ROLE=all`); do not inherit operator .env `web`.
process.env.REMINDER_ROLE = 'all';
// Keep the global 127.0.0.1 rate-limit bucket high enough for all sequential web-* test files.
process.env.WEB_RATE_LIMIT_MAX ??= '2000';
// Callbacks need a signing secret; a worktree without .env has none.
process.env.NOTIFY_WEBHOOK_SECRET = 'integration-only-webhook-secret';
