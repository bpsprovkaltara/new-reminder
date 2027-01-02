/**
 * Server web kedua dengan SSO aktif, memakai build dan DB E2E yang sama. Bawaannya Accounts
 * tiruan; `E2E_ACCOUNTS_URL` + `E2E_ACCOUNTS_SECRET` menunjuk Accounts sungguhan yang sudah
 * mengenal klien `new-reminder` dan akun Google uji di bawah.
 */
import { getPrisma } from '../packages/domain/src/infra/prisma';
import { fakeAccounts } from '../test/integration/support/fake-accounts';

const id = 'menara-uji-pegawai';
const prisma = getPrisma();
await prisma.menaraPegawai.create({ data: { id, nip: id, namaLengkap: 'Uji Pengelola', status: 'AKTIF' } });
await prisma.adminUser.create({ data: { email: 'pengelola@test.local', menaraPegawaiId: id } });

const { config } = fakeAccounts({
  'google-pegawai': { menara_id: id },
  'google-tanpa-akses': { menara_id: 'menara-uji-tidak-dikenal' },
});
Object.assign(process.env, {
  ACCOUNTS_SSO_ENABLED: 'true',
  ACCOUNTS_URL: process.env.E2E_ACCOUNTS_URL ?? config.ACCOUNTS_URL,
  ACCOUNTS_CLIENT_ID: config.ACCOUNTS_CLIENT_ID,
  ACCOUNTS_CLIENT_SECRET: process.env.E2E_ACCOUNTS_SECRET ?? config.ACCOUNTS_CLIENT_SECRET,
  ACCOUNTS_ALLOW_PASSWORD_LOGIN: 'emergency_only',
});
const server = Bun.spawn(['bun', 'apps/server/src/main.ts'], { env: process.env, stdio: ['ignore', 'inherit', 'inherit'] });
process.on('SIGTERM', () => server.kill());
process.exit(await server.exited);
