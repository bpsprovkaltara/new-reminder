# Antrean terjadwal

## Sub-features
Scheduler menyiapkan pengiriman dan memasukkannya ke antrean uji.

## How to get to it (user POV)
Admin mengonfigurasi reminder dan memeriksa antrean pada dashboard.

## Driving it with Playwright
Belum terjangkau oleh helper: role `web` sengaja tidak menjalankan scheduler atau worker. Buktikan antrean hanya jika ada boundary scheduler/clock terisolasi yang dapat dijalankan tanpa koneksi atau pengiriman WhatsApp; catat job dan payload Redis uji.

## Gotchas
Jangan menghidupkan role `all` atau `worker` untuk mengatasi keterbatasan ini. Tidak ada bukti job terjadwal dalam run helper saat ini.
