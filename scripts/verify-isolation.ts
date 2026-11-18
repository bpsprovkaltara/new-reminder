/** Preflight dan cleanup hanya untuk DB/key uji yang dinamai helper verifikasi. */
import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { assertTestDatabaseName, loadEnvTest, redisKeyPrefix, testDatabaseNames, testRedisUrl, testServerUrl } from '../test/support/test-db';

loadEnvTest();
const slug = process.env.TEST_DB_SLUG ?? '';
if (!/^verify_nr_[a-f0-9]{12}$/.test(slug)) throw new Error('Slug verifikasi tidak valid');
const server = testServerUrl();
if (!server) throw new Error('TEST_DATABASE_URL wajib tersedia');
const names = testDatabaseNames(slug, '_e2e');
const adminUrl = new URL(server);
adminUrl.pathname = '/postgres';
const db = new PrismaClient({ datasourceUrl: adminUrl.toString() });
const redis = new Redis(testRedisUrl(process.env.TEST_REDIS_URL?.trim() || undefined));
const prefix = redisKeyPrefix(`${slug}_e2e`);

async function keys(): Promise<string[]> {
  let cursor = '0';
  const result: string[] = [];
  do {
    const [next, batch] = await redis.scan(cursor, 'MATCH', `${prefix}*`, 'COUNT', 100);
    cursor = next;
    result.push(...batch);
  } while (cursor !== '0');
  return result;
}

try {
  if (process.argv[2] === 'check') {
    for (const name of [names.template, names.run]) {
      const rows = await db.$queryRawUnsafe<unknown[]>('SELECT 1 FROM pg_database WHERE datname = $1', name);
      if (rows.length) throw new Error(`DB uji sudah ada: ${name}`);
    }
    if ((await keys()).length) throw new Error('Prefix Redis uji sudah digunakan');
  } else if (process.argv[2] === 'cleanup') {
    for (const name of [names.run, names.template]) {
      assertTestDatabaseName(name);
      await db.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    }
    const owned = await keys();
    if (owned.length) await redis.del(...owned);
  } else throw new Error('Gunakan check atau cleanup');
} finally {
  redis.disconnect();
  await db.$disconnect();
}
