/**
 * Seed dev/test: admin dashboard dari prisma/test-accounts.ts dengan sandi
 * TEST_PASSWORD (Argon2id). Idempoten: seed ulang mengembalikan sandi.
 * Admin produksi dibuat lewat `web:bootstrap-admin` dengan nilai eksplisit.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { TEST_ADMIN_ACCOUNTS, TEST_PASSWORD, seedRefusalReason } from './test-accounts';

const refusal = seedRefusalReason(process.env);
if (refusal) throw new Error(`Seed akun uji ditolak: ${refusal}`);

const prisma = new PrismaClient();
try {
  const passwordHash = await Bun.password.hash(TEST_PASSWORD, { algorithm: 'argon2id' });
  for (const { email } of TEST_ADMIN_ACCOUNTS) {
    await prisma.adminUser.upsert({ where: { email }, update: { passwordHash }, create: { email, passwordHash } });
  }
  console.log(`Akun uji: ${TEST_ADMIN_ACCOUNTS.map((a) => a.email).join(', ')} (sandi TEST_PASSWORD).`);
} finally {
  await prisma.$disconnect();
}
