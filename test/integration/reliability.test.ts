import { describe, test, beforeAll, afterAll } from 'vitest';
import assert from 'node:assert/strict';
// DATABASE_URL points at this worktree's run DB (test/support/test-env.ts, integration setupFiles).
import * as db from '../../src/db/database';
import { getPrisma } from '../../src/infra/prisma';
import * as sentRepo from '../../src/repositories/sent-message.repository';
import * as autoResendRepo from '../../src/repositories/auto-resend.repository';

describe('reliability (integration)', () => {
  beforeAll(async () => {
    await db.connect();
  });

  afterAll(async () => {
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
    const first = await sentRepo.markDispatchedOnce(getPrisma(), key);
    const second = await sentRepo.markDispatchedOnce(getPrisma(), key);

    assert.equal(first, true);
    assert.equal(second, false);
  });

  test('auto resend claim only succeeds for matching followup count', async () => {
    const base = Date.now();
    const phone = `62812${base}`;
    const date = '2026-04-25';
    const type = 'pagi';

    await db.upsertUser(phone, 'Reliability Tester', 'user');
    await autoResendRepo.upsertAutoResend(getPrisma(), {
      phone,
      date,
      type,
      followupCount: 0,
      maxFollowups: 2,
      nextRunAt: new Date(base - 1000).toISOString(),
      name: 'Reliability Tester',
    });

    const wrongClaim = await autoResendRepo.tryClaim(getPrisma(), phone, date, type, 1, new Date(base + 5000).toISOString());
    const goodClaim = await autoResendRepo.tryClaim(getPrisma(), phone, date, type, 0, new Date(base + 10000).toISOString());

    assert.equal(wrongClaim, false);
    assert.equal(goodClaim, true);
  });
});
