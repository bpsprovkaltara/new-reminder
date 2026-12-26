import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as db from '../db/database';
import { parseCsvRows, dedupeByPhone } from '../services/user-import.service';

async function main(): Promise<void> {
  const csvArg = process.argv[2];
  if (!csvArg) {
    throw new Error('Gunakan: npm run users:import -- <path-csv>');
  }

  const csvPath = resolve(process.cwd(), csvArg);
  const csvContent = await readFile(csvPath, 'utf8');
  const { rows, skipped } = parseCsvRows(csvContent, 'name,phone');

  if (rows.length === 0) {
    throw new Error('Tidak ada data valid untuk diimport.');
  }

  const deduped = dedupeByPhone(rows);

  await db.connect();
  try {
    for (const row of deduped) {
      await db.upsertUser(row.phone, row.name, 'user');
    }
  } finally {
    await db.close();
  }

  console.log(
    [
      `Import selesai dari: ${csvPath}`,
      `- Total baris valid: ${rows.length}`,
      `- Total user unik (by phone): ${deduped.length}`,
      `- Total baris dilewati: ${skipped.length}`,
      ...skipped.map((item) => `  * Baris ${item.line}: ${item.reason}`),
    ].join('\n'),
  );
}

main().catch((error) => {
  console.error('[users:import] gagal:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
