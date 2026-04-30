import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import * as db from '../db/database';

type CsvRow = {
  line: number;
  name: string;
  phone: string;
};

function normalizePhone(rawPhone: string): string | null {
  const compact = rawPhone.replace(/[^\d+]/g, '').replace(/^\+/, '');
  const normalized = compact.startsWith('0') ? `62${compact.slice(1)}` : compact;
  if (!/^62\d{8,13}$/.test(normalized)) return null;
  return normalized;
}

function parseCsvRows(content: string): { rows: CsvRow[]; skipped: string[] } {
  const rows: CsvRow[] = [];
  const skipped: string[] = [];
  const lines = content.split(/\r?\n/);

  lines.forEach((rawLine, idx) => {
    const lineNumber = idx + 1;
    const line = rawLine.trim();
    if (!line) return;
    const [nameRaw, phoneRaw, ...rest] = line.split(',');
    if (!nameRaw || !phoneRaw || rest.length > 0) {
      skipped.push(`Baris ${lineNumber}: format harus "nama,nomor".`);
      return;
    }
    const name = nameRaw.trim();
    const phone = normalizePhone(phoneRaw.trim());
    if (name.length < 2) {
      skipped.push(`Baris ${lineNumber}: nama minimal 2 karakter.`);
      return;
    }
    if (!phone) {
      skipped.push(`Baris ${lineNumber}: nomor WhatsApp tidak valid (${phoneRaw.trim()}).`);
      return;
    }
    rows.push({ line: lineNumber, name, phone });
  });

  return { rows, skipped };
}

async function main(): Promise<void> {
  const csvArg = process.argv[2];
  if (!csvArg) {
    throw new Error('Gunakan: npm run users:import -- <path-csv>');
  }

  const csvPath = resolve(process.cwd(), csvArg);
  const csvContent = await readFile(csvPath, 'utf8');
  const { rows, skipped } = parseCsvRows(csvContent);

  if (rows.length === 0) {
    throw new Error('Tidak ada data valid untuk diimport.');
  }

  const dedupedByPhone = new Map<string, CsvRow>();
  rows.forEach((row) => dedupedByPhone.set(row.phone, row));

  await db.connect();
  try {
    for (const row of dedupedByPhone.values()) {
      await db.upsertUser(row.phone, row.name, 'user');
    }
  } finally {
    await db.close();
  }

  console.log(
    [
      `Import selesai dari: ${csvPath}`,
      `- Total baris valid: ${rows.length}`,
      `- Total user unik (by phone): ${dedupedByPhone.size}`,
      `- Total baris dilewati: ${skipped.length}`,
      ...skipped.map((item) => `  * ${item}`),
    ].join('\n'),
  );
}

main().catch((error) => {
  console.error('[users:import] gagal:', error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
