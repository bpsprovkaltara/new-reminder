export type CsvColumnOrder = 'name,phone' | 'phone,name';

export type ParsedCsvRow = {
  line: number;
  name: string;
  phone: string;
};

export type ParseCsvResult = {
  rows: ParsedCsvRow[];
  skipped: Array<{ line: number; reason: string }>;
};

/** Stands in for the phone (primary key) of a Menara user whose number went to someone else. Never active. */
export const NO_NUMBER_PREFIX = 'no-number:';

export function normalizePhone(rawPhone: string): string | null {
  const compact = rawPhone.replace(/[^\d+]/g, '').replace(/^\+/, '');
  const normalized = compact.startsWith('0') ? `62${compact.slice(1)}` : compact;
  if (!/^62\d{8,13}$/.test(normalized)) return null;
  return normalized;
}

export function parseCsvRows(content: string, columnOrder: CsvColumnOrder = 'name,phone'): ParseCsvResult {
  const rows: ParsedCsvRow[] = [];
  const skipped: Array<{ line: number; reason: string }> = [];
  const lines = content.split(/\r?\n/);
  const formatHint = columnOrder === 'phone,name' ? '"nomor,nama"' : '"nama,nomor"';

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trim();
    const lineNumber = idx + 1;
    if (!line) return;
    if (line.startsWith('#')) return;
    const parts = line.split(',');
    if (parts.length !== 2) {
      skipped.push({ line: lineNumber, reason: `format harus ${formatHint}.` });
      return;
    }
    const [firstRaw, secondRaw] = parts;
    const nameRaw = columnOrder === 'name,phone' ? firstRaw : secondRaw;
    const phoneRaw = columnOrder === 'name,phone' ? secondRaw : firstRaw;
    const name = (nameRaw ?? '').trim();
    const phone = normalizePhone((phoneRaw ?? '').trim());
    if (name.length < 2) {
      skipped.push({ line: lineNumber, reason: 'nama minimal 2 karakter.' });
      return;
    }
    if (!phone) {
      skipped.push({ line: lineNumber, reason: `nomor WhatsApp tidak valid (${(phoneRaw ?? '').trim()}).` });
      return;
    }
    rows.push({ line: lineNumber, name, phone });
  });

  return { rows, skipped };
}

export function dedupeByPhone(rows: ParsedCsvRow[]): ParsedCsvRow[] {
  const map = new Map<string, ParsedCsvRow>();
  for (const r of rows) map.set(r.phone, r);
  return Array.from(map.values());
}
