# Produk new-reminder

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Pegawai yang menerima pengingat absensi WhatsApp serta admin yang mengoperasikan bot melalui dashboard. Audience dan alur mengikuti README/source existing yang dikonfirmasi untuk dokumentasi ini.

## Product Purpose

Mengirim reminder terjadwal, mencatat konfirmasi, memantau hasil delivery, dan menyediakan notifikasi WhatsApp ad-hoc kepada pengguna terdaftar. Keberhasilan dinilai dari status pengiriman/konfirmasi yang bisa ditelusuri, bukan hanya enqueue sukses.

## Operating Context

Role all, scheduler, worker dan web berbagi PostgreSQL/Redis. Scheduler mengantrekan; satu worker memiliki sesi WhatsApp per akun/sessionId; web melayani REST dan SPA. Infrastruktur DB/Redis berada di luar compose aplikasi. Admin menggunakan sesi cookie/CSRF; aplikasi eksternal memakai API key berscope.

## Capabilities and Constraints

- Dashboard mengelola reminder, pengguna, tim, peserta, jadwal, pengiriman, notifikasi dan administrasi.
- Reminder memperhitungkan hari kerja/libur/cuti, follow-up, suppression, idempotensi dan SLA.
- Notifikasi asinkron mempunyai status, idempotency per caller dan callback bertanda HMAC.
- Ack WhatsApp 463 dapat merekonsiliasi SENT ke FAILED dan memblokir outreach; pesan masuk membuka blokir.
- Sesi Baileys persisten di PostgreSQL; folder auth lama bukan sumber state aktif.
- PII, isi WhatsApp, token dan pairing credentials tidak masuk log/dokumen publik.

## Brand Commitments

Nama new-reminder dan dashboard operasi berbahasa Indonesia mengikuti implementasi. Komponen visual memakai design system BPS Provinsi Kalimantan Utara yang sudah diimpor; tidak mengganti identitas.

## Evidence on Hand

[README](README.md), [API](docs/api.md), [integrasi notifikasi](docs/notification-integration-guide.md), schema/migrations, routes dan test adalah bukti kemampuan. Source root src adalah symlink domain API; struktur paket kanonik berada di apps/api dan apps/web.

## Product Principles

1. State bisnis dan sesi yang penting bertahan melewati restart.
2. Konfirmasi/status terminal/idempotensi tidak dilemahkan untuk menyederhanakan alur.
3. Dashboard menjelaskan kondisi operasi; hak admin dan integrasi dibatasi mekanisme autentikasi yang sesuai.
4. Privasi pegawai dan integritas callback menjadi batas setiap integrasi.
