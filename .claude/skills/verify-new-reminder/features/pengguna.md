# Pengguna

## Sub-features
Admin menambah pengguna dan melihatnya dalam tabel.

## How to get to it (user POV)
Masuk sebagai admin, buka `/users`, pilih Tambah User, isi nomor dan nama fiktif, lalu Simpan.

## Driving it with Playwright
Jalankan `scripts/verify-new-reminder.sh`; tes memeriksa sel tabel dan baris PostgreSQL uji. Bukti UI dan DB ada di `test-results/verify/pengguna/`.

## Gotchas
Nomor hanya contoh; role web tidak memulai worker atau Baileys. Database run dihapus setelah tes.
