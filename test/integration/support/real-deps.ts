// Integration harness for tests that run against real Postgres and Redis.
// Import this BEFORE any src module: env.ts reads process.env at import time,
// and dotenv never overrides values already set here.
//
// Runs when DATABASE_URL_TEST is set (or RUN_INTEGRATION_TESTS=1, which reuses
// DATABASE_URL); otherwise suites built with `describeIntegration` are skipped.
import { describe } from 'node:test';

const dbUrl = process.env.DATABASE_URL_TEST?.trim()
  || (process.env.RUN_INTEGRATION_TESTS === '1' ? process.env.DATABASE_URL?.trim() : undefined);

export const runIntegration = Boolean(dbUrl);

if (dbUrl) {
  // Unconditional: a .env DATABASE_URL must never win over the test database.
  process.env.DATABASE_URL = dbUrl;
  // Keep test jobs off the dev queue (db 0), where a live worker could send real WhatsApp messages.
  process.env.REDIS_URL = process.env.REDIS_URL_TEST?.trim() || 'redis://localhost:6379/15';
}
process.env.WEB_JWT_ACCESS_SECRET = process.env.WEB_JWT_ACCESS_SECRET ?? 'x'.repeat(32);

export const describeIntegration = runIntegration ? describe : describe.skip;

/** Unique phone per test so assertions never collide with other rows in the DB. */
export function uniquePhone(): string {
  return `62899${Date.now()}${Math.floor(Math.random() * 1000)}`;
}
