import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_ADMIN_ACCOUNTS, TEST_PASSWORD, seedRefusalReason } from '../../prisma/test-accounts';

describe('akun uji dan guard seed', () => {
  test('admin@test.local dengan TEST_PASSWORD', () => {
    assert.equal(TEST_PASSWORD, 'Test1234!');
    assert.deepEqual(TEST_ADMIN_ACCOUNTS.map((a) => a.email), ['admin@test.local']);
  });

  for (const url of [
    'postgresql://u@localhost:5432/new_reminder',
    'postgresql://u@127.0.0.1:5432/new_reminder_dev',
    'postgresql://u@[::1]:5432/new_reminder_main_test',
  ]) {
    test(`mengizinkan DB dev/test lokal: ${url}`, () => assert.equal(seedRefusalReason({ DATABASE_URL: url }), null));
  }

  for (const [env, reason] of [
    [{ NODE_ENV: 'production', DATABASE_URL: 'postgresql://u@localhost:5432/new_reminder' }, 'NODE_ENV=production'],
    [{}, 'DATABASE_URL kosong'],
    [{ DATABASE_URL: 'bukan url' }, 'tidak valid'],
    [{ DATABASE_URL: 'postgresql://u@postgres:5432/new_reminder' }, 'bukan localhost'],
    [{ DATABASE_URL: 'postgresql://u@localhost:5432/new_reminder?host=prod.example.com' }, 'bukan localhost'],
    [{ DATABASE_URL: 'postgresql://u@localhost:5432/new_reminder_prod' }, 'new_reminder_prod'],
  ] as const) {
    test(`menolak ${JSON.stringify(env)}`, () => assert.match(seedRefusalReason(env) ?? '', new RegExp(reason.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))));
  }
});
