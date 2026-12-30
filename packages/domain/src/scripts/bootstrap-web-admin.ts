/**
 * One-shot: create a dashboard admin (AdminUser) with an Argon2id hash, or link one to a Menara employee.
 *
 * Usage:
 *   DATABASE_URL=... bun run web:bootstrap-admin -- <email> <password>
 *   # or, also for a password that starts with a dash
 *   WEB_BOOTSTRAP_EMAIL=a@x.com WEB_BOOTSTRAP_PASSWORD='secret' bun run web:bootstrap-admin
 *   # SSO: no password needed; an existing unlinked admin keeps its password and active status
 *   DATABASE_URL=... bun run web:bootstrap-admin -- <email> --menara-id <id>
 */
import 'dotenv/config';
import * as db from '../db/database';
import { bunPasswordHasher } from '../adapters/auth/bun-password-hasher';

// Tanpa default: akun dev/test datang dari `db:seed` (prisma/test-accounts.ts).
async function main() {
  const email = (process.argv[2] || process.env.WEB_BOOTSTRAP_EMAIL || '').trim().toLowerCase();
  // A mistyped flag must never become an email or a password.
  if (email.startsWith('-') || (process.argv[3]?.startsWith('-') && process.argv[3] !== '--menara-id')) {
    throw new Error('Usage: bun run web:bootstrap-admin -- <email> (<password> | --menara-id <id>)');
  }
  if (process.argv[3] === '--menara-id') {
    const id = process.argv[4]?.trim();
    if (!email || !id || process.argv.length !== 5) {
      throw new Error('Usage: bun run web:bootstrap-admin -- <email> --menara-id <id>');
    }
    const admin = await db.bootstrapMenaraAdmin(email, id);
    console.log('Linked admin:', admin.id);
    return;
  }
  const password = process.argv[3] || process.env.WEB_BOOTSTRAP_PASSWORD || '';
  if (!email || !password || process.argv.length > 4) {
    console.error('Usage: bun run web:bootstrap-admin -- <email> <password>');
    console.error('Or set WEB_BOOTSTRAP_EMAIL and WEB_BOOTSTRAP_PASSWORD.');
    process.exit(1);
  }
  const existing = await db.findAdminUserByEmail(email);
  if (existing) {
    console.error('Admin already exists:', email);
    process.exit(1);
  }
  const passwordHash = await bunPasswordHasher.hash(password);
  const row = await db.createAdminUser(email, passwordHash);
  console.log('Created admin:', row.email, row.id);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
