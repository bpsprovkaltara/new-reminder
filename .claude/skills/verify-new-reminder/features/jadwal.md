# Jadwal

## Sub-features
Dashboard menampilkan jadwal pada hari aktif.

## How to get to it (user POV)
Masuk sebagai admin dan buka `/schedule`.

## Driving it with Playwright
Di instance role web milik sesi, navigasi ke `/schedule` dan periksa heading `Jadwal (hari aktif)` serta data yang disiapkan fixture. Simpan screenshot, ARIA dan bukti data uji sebelum cleanup.

## Gotchas
Belum dicakup helper otomatis. Jangan menyimpulkan job telah dijadwalkan hanya dari tampilan jadwal.
