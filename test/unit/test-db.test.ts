import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assertTestDatabaseName,
  assertTestDatabaseUrl,
  databaseUrl,
  prepareTestDatabase,
  redisKeyPrefix,
  testDatabaseNames,
  testRedisUrl,
  testServerUrl,
  worktreeSlug,
  type AdminClient,
} from '../support/test-db';

describe('guard DB/Redis uji', () => {
  test('nama DB wajib berakhiran _test dan aman', () => {
    assert.equal(assertTestDatabaseName('new_reminder_main_test'), 'new_reminder_main_test');
    for (const name of ['new_reminder', 'new_reminder_dev', 'x_test; DROP', 'X_test', 'x_test_']) {
      assert.throws(() => assertTestDatabaseName(name), /ditolak/);
    }
  });

  test('server Postgres uji hanya lokal, tanpa override host', () => {
    assert.equal(testServerUrl({}), null);
    assert.equal(testServerUrl({ TEST_DATABASE_URL: 'postgresql://u@localhost:5432/' })?.hostname, 'localhost');
    assert.throws(() => testServerUrl({ TEST_DATABASE_URL: 'postgresql://u@db.example.com:5432/' }), /localhost/);
    assert.throws(() => testServerUrl({ TEST_DATABASE_URL: 'postgresql://u@localhost:5432/?host=prod' }), /localhost/);
    assert.throws(() => testServerUrl({ TEST_DATABASE_URL: 'mysql://u@localhost/' }), /skema/);
  });

  test('DATABASE_URL_TEST tangan tetap lewat guard', () => {
    assert.ok(assertTestDatabaseUrl('postgresql://u@127.0.0.1:5432/new_reminder_test'));
    assert.throws(() => assertTestDatabaseUrl('postgresql://u@localhost:5432/new_reminder'), /ditolak/);
    assert.throws(() => assertTestDatabaseUrl('postgresql://u@prod:5432/new_reminder_test'), /localhost/);
  });

  test('nama turunan slug; URL tidak pernah keluar dari pola', () => {
    assert.deepEqual(testDatabaseNames('fitur_x'), { template: 'new_reminder_fitur_x_tmpl_test', run: 'new_reminder_fitur_x_test' });
    assert.equal(testDatabaseNames('main', '_e2e').run, 'new_reminder_main_e2e_test');
    assert.equal(databaseUrl(new URL('postgresql://u@localhost:5432/'), 'new_reminder_main_test'), 'postgresql://u@localhost:5432/new_reminder_main_test');
    assert.throws(() => databaseUrl(new URL('postgresql://u@localhost:5432/'), 'new_reminder'), /ditolak/);
    assert.equal(worktreeSlug('/tmp', { TEST_DB_SLUG: 'Fitur-Baru' }), 'fitur_baru');
  });

  test('Redis uji: lokal, DB 1–15 (default 15), DB 0 ditolak; prefix per slug', () => {
    assert.equal(testRedisUrl(), 'redis://localhost:6379/15');
    assert.equal(testRedisUrl('redis://127.0.0.1:6379/3'), 'redis://127.0.0.1:6379/3');
    assert.throws(() => testRedisUrl('redis://localhost:6379/0'), /DB 1–15/);
    assert.throws(() => testRedisUrl('redis://localhost:6379/16'), /DB 1–15/);
    assert.throws(() => testRedisUrl('redis://cache.example.com:6379/15'), /localhost/);
    assert.equal(redisKeyPrefix('fitur_x'), 'fitur_x:');
  });

  test('slug tidak aman ditolak sebelum query pertama', async () => {
    const sql: string[] = [];
    const admin: AdminClient = { query: async (q) => (sql.push(q), []) };
    await assert.rejects(
      prepareTestDatabase({ server: new URL('postgresql://u@localhost/'), slug: 'a-b', admin, hash: 'h', migrate: () => {} }),
      /ditolak/,
    );
    assert.deepEqual(sql, []);
  });

  test('templat dimigrasikan hanya saat hash berubah; DB run selalu dari templat', async () => {
    let comment: string | undefined;
    const sql: string[] = [];
    const admin: AdminClient = {
      query: async (q) => {
        sql.push(q);
        const set = q.match(/COMMENT ON DATABASE .* IS '(.*)'/);
        if (set) comment = set[1];
        return q.startsWith('SELECT') && comment ? [{ comment }] : [];
      },
    };
    let migrations = 0;
    const opts = { server: new URL('postgresql://u@localhost/'), slug: 'main', admin, migrate: () => void migrations++ };
    await prepareTestDatabase({ ...opts, hash: 'h1' });
    const url = await prepareTestDatabase({ ...opts, hash: 'h1' });
    assert.equal(migrations, 1);
    await prepareTestDatabase({ ...opts, hash: 'h2' });
    assert.equal(migrations, 2);
    assert.equal(url, 'postgresql://u@localhost/new_reminder_main_test');
    assert.equal(sql.filter((q) => q.includes('TEMPLATE "new_reminder_main_tmpl_test"')).length, 3);
  });
});
