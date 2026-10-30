/**
 * Dijalankan sekali sebelum `node --test`: siapkan templat dan DB run
 * worktree ini. Tanpa `TEST_DATABASE_URL`, suite integrasi skip.
 */
import { PrismaClient } from '@prisma/client';
import { loadEnvTest, migrationsHash, prepareTestDatabase, prismaMigrate, testServerUrl, worktreeSlug } from './test-db';

loadEnvTest();
const server = testServerUrl();
if (!server) {
  console.warn('[test-db] TEST_DATABASE_URL kosong: suite integrasi di-skip (lihat docs/testing.md).');
} else {
  // URL server tanpa nama DB: koneksi admin memakai DB pemeliharaan `postgres`.
  const adminUrl = new URL(server);
  if (adminUrl.pathname === '' || adminUrl.pathname === '/') adminUrl.pathname = '/postgres';
  const prisma = new PrismaClient({ datasourceUrl: adminUrl.toString() });
  try {
    const url = await prepareTestDatabase({
      server,
      slug: worktreeSlug(),
      admin: { query: (sql, params = []) => prisma.$queryRawUnsafe(sql, ...params) },
      hash: migrationsHash(),
      migrate: prismaMigrate,
    });
    console.log(`[test-db] ${new URL(url).pathname.slice(1)} siap`);
  } finally {
    await prisma.$disconnect();
  }
}
