# CLAUDE Project Guide

Dokumen ini berisi konteks singkat proyek agar agent/kontributor bisa bekerja konsisten.

## Ringkasan Proyek

- Nama: `new-reminder`
- Tujuan: bot WhatsApp untuk reminder kegiatan pegawai
- Runtime: Node.js + TypeScript
- Entry point: `src/index.ts`

## Struktur Kode Penting

- `src/index.ts` - bootstrap aplikasi, health server, lifecycle
- `src/modules/handler.ts` - parsing pesan masuk dan command WhatsApp
- `src/modules/scheduler.ts` - jadwal pengiriman reminder
- `src/modules/whatsapp.ts` - integrasi client Baileys
- `src/db/database.ts` - akses data PostgreSQL
- `src/config/*` - konfigurasi env/default/time
- `test/*` - test suite

## Perintah yang Sering Dipakai

```bash
npm install
npm run dev
npm run lint
npm run test
npm run build
```

## Aturan Kontribusi Teknis

- Gunakan TypeScript dengan style existing project
- Prioritaskan perubahan kecil, jelas, dan teruji
- Jika menambah variabel env baru, update:
  - `src/config/env.ts`
  - `.env.example`
  - `.env.docker.example` (jika relevan)
  - dokumentasi terkait
- Jangan mengubah perilaku command WhatsApp tanpa memperbarui dokumentasi user/admin

## Checklist Sebelum Selesai

1. Pastikan `npm run lint` lolos
2. Jalankan `npm run test` untuk area yang terdampak
3. Pastikan health endpoint masih berjalan
4. Tulis update di `CHANGELOG.md` jika ada perubahan fungsional

## Keamanan dan Rahasia

- Jangan commit secret/kredensial
- `DATABASE_URL`, token, dan nomor sensitif harus diambil dari environment
- Hindari logging data sensitif yang tidak perlu

## Dokumentasi Referensi

- `README.md` - dokumentasi umum proyek
- `docs/docker-deployment.md` - deployment di VPS dengan Docker
- `CHANGELOG.md` - riwayat perubahan
