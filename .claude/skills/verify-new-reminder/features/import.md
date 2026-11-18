# Import pengguna

## Sub-features
Admin membuka Bulk Add (CSV) dan mengimpor daftar pengguna.

## How to get to it (user POV)
Buka `/users`, pilih Bulk Add (CSV), lalu masukkan CSV fiktif.

## Driving it with Playwright
Di instance uji milik sesi, kirim CSV fiktif, periksa ringkasan UI dan baris DB uji, lalu simpan screenshot, ARIA dan bukti DB.

## Gotchas
Belum dicakup helper otomatis; jangan gunakan daftar pegawai atau nomor sungguhan.
