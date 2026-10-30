/**
 * Akun uji seragam (TESTING.md workspace §4): satu sumber untuk seed dev,
 * test, dan E2E. Sandi bukan rahasia; seed menolak menanamnya di produksi,
 * di host non-lokal, atau di DB selain `new_reminder`, `*_dev`, `*_test`.
 *
 * Dashboard hanya punya `AdminUser` (email + sandi): tanpa peran, status
 * aktif, atau unit, jadi akun negatif `nonaktif`/`tanpaunit`/`pegawai2`
 * belum bisa diwakili.
 */

export const TEST_PASSWORD = 'Test1234!';

export const TEST_ADMIN_ACCOUNTS: readonly { email: string }[] = [{ email: 'admin@test.local' }];

/** Alasan seed ditolak, atau `null` bila boleh. */
export function seedRefusalReason(env: Record<string, string | undefined>): string | null {
  if (env.NODE_ENV === 'production') return 'NODE_ENV=production';
  const value = env.DATABASE_URL;
  if (!value) return 'DATABASE_URL kosong';
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return 'DATABASE_URL tidak valid';
  }
  // Prisma menerima override host lewat query; host lokal yang membedakan dev.
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.searchParams.has('host')) {
    return `host database "${url.hostname}" bukan localhost`;
  }
  const name = decodeURIComponent(url.pathname.replace(/^\//, ''));
  if (name === 'new_reminder' || /^[a-z0-9_]+_(dev|test)$/.test(name)) return null;
  return `nama database "${name}" bukan new_reminder, *_dev, atau *_test`;
}
