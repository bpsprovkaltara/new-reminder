/**
 * E2E Playwright: Chromium headless terhadap API role `web` (yang juga
 * menyajikan SPA) di port bebas, dengan DB `new_reminder_<slug>_e2e_test`
 * dan Redis uji ber-prefix sendiri (lihat docs/testing.md).
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';
import {
  databaseUrl,
  loadEnvTest,
  redisKeyPrefix,
  testDatabaseNames,
  testRedisUrl,
  testServerUrl,
  worktreeSlug,
} from './test/support/test-db';

loadEnvTest();
const server = testServerUrl();
if (!server) {
  throw new Error('E2E butuh TEST_DATABASE_URL (env atau .env.test); lihat docs/testing.md.');
}
const slug = worktreeSlug();

// Port dipilih sekali di proses utama; worker mewarisi lewat env.
const freePort = () =>
  execFileSync(process.execPath, [
    '-e',
    "const s=require('net').createServer().listen(0,'127.0.0.1',()=>{console.log(s.address().port);s.close()})",
  ])
    .toString()
    .trim();
process.env.E2E_PORT ??= freePort();
process.env.E2E_SSO_PORT ??= freePort();
const baseURL = `http://127.0.0.1:${process.env.E2E_PORT}`;
const serverEnv = {
  REMINDER_ROLE: 'web',
  HEALTH_BIND: '127.0.0.1',
  DATABASE_URL: databaseUrl(server, testDatabaseNames(slug, '_e2e').run),
  REDIS_URL: testRedisUrl(process.env.TEST_REDIS_URL?.trim() || undefined),
  // Antrean dan key E2E terpisah dari suite Vitest worktree yang sama.
  REDIS_KEY_PREFIX: redisKeyPrefix(`${slug}_e2e`),
  WEB_JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  WEB_COOKIE_SECURE: 'false',
  // Semua request E2E datang dari 127.0.0.1 dan counter ada di Redis lintas run;
  // batas produksi (300/menit) membuat suite penuh kena 429 secara acak.
  WEB_RATE_LIMIT_MAX: '100000',
};
const build = process.env.E2E_SKIP_BUILD === '1' ? '' : 'bun run build:web && ';

export default defineConfig({
  testDir: 'e2e',
  forbidOnly: !!process.env.CI,
  // PW_WORKERS adalah anggaran mesin (TESTING.md §5e); jangan kembali ke default Playwright.
  workers: process.env.CI ? 1 : Number(process.env.PW_WORKERS ?? 2),
  // Run yang macet harus melepas browser slot. Mencakup build dan setup DB di webServer.
  globalTimeout: 45 * 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    { name: 'setup', testMatch: /\.setup\.ts$/ },
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, dependencies: ['setup'] },
  ],
  // Dijalankan berurutan: server SSO memakai build dan DB yang disiapkan server pertama.
  webServer: [
    {
      command: `bun e2e/setup-db.ts && ${build}bun apps/server/src/main.ts`,
      url: `${baseURL}/readyz`,
      reuseExistingServer: false,
      timeout: 600_000,
      stdout: 'pipe',
      env: { ...serverEnv, PORT: process.env.E2E_PORT },
    },
    {
      command: 'bun e2e/sso-server.ts',
      url: `http://127.0.0.1:${process.env.E2E_SSO_PORT}/readyz`,
      reuseExistingServer: false,
      stdout: 'pipe',
      env: {
        ...serverEnv,
        PORT: process.env.E2E_SSO_PORT,
        WEB_PUBLIC_URL: `http://localhost:${process.env.E2E_SSO_PORT}`,
      },
    },
  ],
});
