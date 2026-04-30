const { describe, before, after, test } = require('node:test');
const assert = require('node:assert/strict');

/** Set DATABASE_URL_TEST (or RUN_INTEGRATION_TESTS=1 and DATABASE_URL) to run DB-backed tests. */
const dbUrl = process.env.DATABASE_URL_TEST?.trim()
  || (process.env.RUN_INTEGRATION_TESTS === '1' ? process.env.DATABASE_URL?.trim() : undefined);
if (dbUrl && !process.env.DATABASE_URL?.trim()) {
  process.env.DATABASE_URL = dbUrl;
}

const runDb = Boolean(dbUrl);
const db = runDb ? require('../src/db/database.ts') : null;

(runDb ? describe : describe.skip)('reliability (integration)', () => {
  before(async () => {
    await db.connect();
  });

  after(async () => {
    await db.close();
  });

  test('rate limit denies after max in window', async () => {
    const phone = `62811${Date.now()}01`;
    const max = 2;
    const windowSeconds = 30;

    const first = await db.checkRateLimit(phone, max, windowSeconds);
    const second = await db.checkRateLimit(phone, max, windowSeconds);
    const third = await db.checkRateLimit(phone, max, windowSeconds);

    assert.equal(first.allowed, true);
    assert.equal(second.allowed, true);
    assert.equal(third.allowed, false);
    assert.equal(third.count, max + 1);
  });

  test('idempotency key only dispatches once', async () => {
    const key = `followup|${Date.now()}`;
    const first = await db.markMessageDispatched(key);
    const second = await db.markMessageDispatched(key);

    assert.equal(first, true);
    assert.equal(second, false);
  });

  test('auto resend claim only succeeds for matching followup count', async () => {
    const base = Date.now();
    const phone = `62812${base}`;
    const date = '2026-04-25';
    const type = 'pagi';

    await db.upsertUser(phone, 'Reliability Tester', 'user');
    await db.upsertAutoResendState({
      phone,
      date,
      type,
      followup_count: 0,
      max_followups: 2,
      next_run_at: new Date(base - 1000).toISOString(),
      name: 'Reliability Tester',
    });

    const wrongClaim = await db.tryClaimAutoResendState(phone, date, type, 1, new Date(base + 5000).toISOString());
    const goodClaim = await db.tryClaimAutoResendState(phone, date, type, 0, new Date(base + 10000).toISOString());

    assert.equal(wrongClaim, false);
    assert.equal(goodClaim, true);
  });
});
