/**
 * One-shot: create first dashboard admin (AdminUser) with Argon2id hash.
 *
 * Usage:
 *   DATABASE_URL=... npx tsx src/scripts/bootstrap-web-admin.ts <email> <password>
 *   # or
 *   WEB_BOOTSTRAP_EMAIL=a@x.com WEB_BOOTSTRAP_PASSWORD='secret' npx tsx src/scripts/bootstrap-web-admin.ts
 */
import 'dotenv/config';
import * as db from '../db/database';

// Tanpa default: akun dev/test datang dari `db:seed` (prisma/test-accounts.ts).
async function main() {
  const email = (process.argv[2] || process.env.WEB_BOOTSTRAP_EMAIL || '').trim().toLowerCase();
  const password = process.argv[3] || process.env.WEB_BOOTSTRAP_PASSWORD || '';
  if (!email || !password) {
    console.error('Usage: tsx src/scripts/bootstrap-web-admin.ts <email> <password>');
    console.error('Or set WEB_BOOTSTRAP_EMAIL and WEB_BOOTSTRAP_PASSWORD.');
    process.exit(1);
  }
  const existing = await db.findAdminUserByEmail(email);
  if (existing) {
    console.error('Admin already exists:', email);
    process.exit(1);
  }
  const passwordHash = await Bun.password.hash(password, { algorithm: 'argon2id' });
  const row = await db.createAdminUser(email, passwordHash);
  console.log('Created admin:', row.email, row.id);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
