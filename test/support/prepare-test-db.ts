/**
 * Dijalankan sekali sebelum `node --test`: siapkan templat dan DB run
 * worktree ini. Tanpa `TEST_DATABASE_URL`, suite integrasi skip.
 */
import { prepareLocalTestDatabase } from './test-db';

const url = await prepareLocalTestDatabase();
if (url) console.log(`[test-db] ${new URL(url).pathname.slice(1)} siap`);
else console.warn('[test-db] TEST_DATABASE_URL kosong: suite integrasi di-skip (lihat docs/testing.md).');
