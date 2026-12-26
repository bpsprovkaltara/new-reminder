/**
 * Idempoten: isi tabel `holidays` dari data SKB 3 Menteri (data/holiday-seed.ts).
 * Hanya menambah tanggal yang belum ada; baris yang sudah ada (termasuk edit admin) tidak diubah.
 *
 * Usage: DATABASE_URL=... bun run holidays:seed
 */
import 'dotenv/config';
import { getPrisma, disconnectPrisma } from '../infra/prisma';
import * as holidayRepo from '../repositories/holiday.repository';
import { HOLIDAY_SEED, validateHolidaySeed } from '../data/holiday-seed';

async function main() {
  const rows = validateHolidaySeed(HOLIDAY_SEED);
  const inserted = await holidayRepo.insertMissing(getPrisma(), rows);
  console.log(`Seed libur: ${inserted} baru, ${rows.length - inserted} sudah ada (tidak diubah).`);
}

main()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => disconnectPrisma());
