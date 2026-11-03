/**
 * globalSetup project Vitest `integration`: siapkan templat dan DB run
 * worktree ini sekali per run. Tanpa `TEST_DATABASE_URL` (env atau
 * `.env.test`) project integration gagal, bukan skip hijau.
 */
import { prepareLocalTestDatabase } from './test-db';

export default async function setup(): Promise<void> {
  const url = await prepareLocalTestDatabase();
  if (!url) {
    throw new Error('[test-db] TEST_DATABASE_URL kosong: project integration butuh DB uji (lihat docs/testing.md).');
  }
  console.log(`[test-db] ${new URL(url).pathname.slice(1)} siap`);
}
