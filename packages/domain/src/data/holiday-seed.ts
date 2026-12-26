/**
 * Hari libur nasional dan cuti bersama (SKB 3 Menteri), dimuat oleh `bun run holidays:seed`.
 *
 * Sumber resmi (Kemensetneg / Humas Kemenko PMK):
 * - 2026: SKB Menag No. 1497/2025, Menaker No. 2/2025, MenPANRB No. 5/2025 (19 Sep 2025)
 *   https://www.setneg.go.id/baca/index/inilah_skb_3_menteri_libur_nasional_dan_cuti_bersama_2026
 * - 2027: SKB Menag No. 1205/2026, Menaker No. 3/2026, MenPANRB No. 2/2026 (15 Sep 2026)
 *   https://setneg.go.id/baca/index/inilah_skb_3_menteri_libur_nasional_dan_cuti_bersama_2027
 *   https://kemenkopmk.go.id/node/6444
 * Tanggal 1 Ramadan, Idulfitri, dan Iduladha ditetapkan Menag; admin memperbaiki lewat halaman "Hari Libur".
 * Tahun berikutnya: tambah blok baru setelah SKB terbit; jangan ubah tanggal yang sudah ada.
 */
export interface HolidaySeedRow {
  date: string;
  name: string;
  /** true = libur nasional; false = cuti bersama (tidak dihapus oleh sync API). */
  isNational: boolean;
}

const n = (date: string, name: string): HolidaySeedRow => ({ date, name, isNational: true });
const c = (date: string, name: string): HolidaySeedRow => ({ date, name: `Cuti Bersama ${name}`, isNational: false });

export const HOLIDAY_SEED: readonly HolidaySeedRow[] = [
  // 2026
  n('2026-01-01', 'Tahun Baru 2026 Masehi'),
  n('2026-01-16', 'Isra Mikraj Nabi Muhammad saw.'),
  n('2026-02-17', 'Tahun Baru Imlek 2577 Kongzili'),
  n('2026-03-19', 'Hari Suci Nyepi (Tahun Baru Saka 1948)'),
  n('2026-03-21', 'Idulfitri 1447 H'),
  n('2026-03-22', 'Idulfitri 1447 H'),
  n('2026-04-03', 'Wafat Yesus Kristus'),
  n('2026-04-05', 'Kebangkitan Yesus Kristus (Paskah)'),
  n('2026-05-01', 'Hari Buruh Internasional'),
  n('2026-05-14', 'Kenaikan Yesus Kristus'),
  n('2026-05-27', 'Iduladha 1447 H'),
  n('2026-05-31', 'Hari Raya Waisak 2570 BE'),
  n('2026-06-01', 'Hari Lahir Pancasila'),
  n('2026-06-16', '1 Muharam Tahun Baru Islam 1448 H'),
  n('2026-08-17', 'Proklamasi Kemerdekaan'),
  n('2026-08-25', 'Maulid Nabi Muhammad saw.'),
  n('2026-12-25', 'Kelahiran Yesus Kristus'),
  c('2026-02-16', 'Tahun Baru Imlek 2577 Kongzili'),
  c('2026-03-18', 'Hari Suci Nyepi (Tahun Baru Saka 1948)'),
  c('2026-03-20', 'Idulfitri 1447 H'),
  c('2026-03-23', 'Idulfitri 1447 H'),
  c('2026-03-24', 'Idulfitri 1447 H'),
  c('2026-05-15', 'Kenaikan Yesus Kristus'),
  c('2026-05-28', 'Iduladha 1447 H'),
  c('2026-12-24', 'Kelahiran Yesus Kristus'),
  // 2027
  n('2027-01-01', 'Tahun Baru 2027 Masehi'),
  n('2027-01-05', 'Isra Mikraj Nabi Muhammad saw.'),
  n('2027-02-06', 'Tahun Baru Imlek 2578 Kongzili'),
  n('2027-03-08', 'Hari Suci Nyepi (Tahun Baru Saka 1949)'),
  n('2027-03-10', 'Idulfitri 1448 H'),
  n('2027-03-11', 'Idulfitri 1448 H'),
  n('2027-03-26', 'Wafat Yesus Kristus'),
  n('2027-03-28', 'Kebangkitan Yesus Kristus (Paskah)'),
  n('2027-05-01', 'Hari Buruh Internasional'),
  n('2027-05-06', 'Kenaikan Yesus Kristus'),
  n('2027-05-17', 'Iduladha 1448 H'),
  n('2027-05-20', 'Hari Raya Waisak 2571 BE'),
  n('2027-06-01', 'Hari Lahir Pancasila'),
  n('2027-06-06', '1 Muharam Tahun Baru Islam 1449 H'),
  n('2027-08-15', 'Maulid Nabi Muhammad saw.'),
  n('2027-08-17', 'Proklamasi Kemerdekaan'),
  n('2027-12-25', 'Kelahiran Yesus Kristus'),
  n('2027-12-26', 'Isra Mikraj Nabi Muhammad saw.'),
  c('2027-02-05', 'Tahun Baru Imlek 2578 Kongzili'),
  c('2027-03-09', 'Idulfitri 1448 H'),
  c('2027-03-12', 'Idulfitri 1448 H'),
  c('2027-03-15', 'Idulfitri 1448 H'),
  c('2027-03-25', 'Wafat Yesus Kristus'),
  c('2027-05-18', 'Iduladha 1448 H'),
  c('2027-05-19', 'Waisak 2571 BE'),
  c('2027-12-24', 'Kelahiran Yesus Kristus'),
];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Throws on malformed rows or duplicate dates (`date` is the table key). */
export function validateHolidaySeed(rows: readonly HolidaySeedRow[]): HolidaySeedRow[] {
  const seen = new Set<string>();
  for (const r of rows) {
    if (!DATE_RE.test(r.date) || Number.isNaN(Date.parse(`${r.date}T00:00:00Z`)) || !r.name.trim()) {
      throw new Error(`Seed libur tidak valid: ${JSON.stringify(r)}`);
    }
    if (seen.has(r.date)) throw new Error(`Seed libur duplikat: ${r.date}`);
    seen.add(r.date);
  }
  return [...rows];
}
