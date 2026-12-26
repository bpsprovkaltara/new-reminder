/**
 * Seed dev/test: admin dashboard dari prisma/test-accounts.ts dengan sandi
 * TEST_PASSWORD (Argon2id). Idempoten: seed ulang mengembalikan sandi.
 * Admin produksi dibuat lewat `web:bootstrap-admin` dengan nilai eksplisit.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { bunPasswordHasher } from '../packages/domain/src/adapters/auth/bun-password-hasher';
import { TEST_ADMIN_ACCOUNTS, TEST_PASSWORD, seedRefusalReason } from './test-accounts';

const refusal = seedRefusalReason(process.env);
if (refusal) throw new Error(`Seed akun uji ditolak: ${refusal}`);

const prisma = new PrismaClient();
try {
  const passwordHash = await bunPasswordHasher.hash(TEST_PASSWORD);
  for (const { email } of TEST_ADMIN_ACCOUNTS) {
    await prisma.adminUser.upsert({ where: { email }, update: { passwordHash }, create: { email, passwordHash } });
  }
  console.log(`Akun uji: ${TEST_ADMIN_ACCOUNTS.map((a) => a.email).join(', ')} (sandi TEST_PASSWORD).`);
} finally {
  await prisma.$disconnect();
}
