---
name: verify-new-reminder
description: Verifikasi dashboard new-reminder dan efek database uji dengan Playwright headless tanpa mengirim WhatsApp; gunakan untuk perubahan UI atau alur dashboard.
---

# Verifikasi new-reminder

Baca `docs/testing.md` untuk layanan uji dan akun fiktif; pilih fitur di `features/README.md`. Jalankan dari worktree milik sesi sendiri. Siapkan dependensi dengan `bun install --frozen-lockfile`, Node 22 dan Chromium melalui `bunx playwright install chromium`. Buat `.env.test` sesuai `.env.test.example` dengan koneksi Postgres lokal untuk membuat DB uji serta Redis lokal DB 1–15; jangan salin atau tampilkan sandi. Akun dashboard uji berasal dari `prisma/test-accounts.ts`.

## Launch dan doctor

Jalankan `scripts/verify-new-reminder.sh` dari root. Helper memilih slug acak, memvalidasi koneksi lokal dan memeriksa bahwa DB dan prefix Redis run belum ada. Playwright membuat database `_test` dari migrasi, membangun web, lalu memulai API role `web` pada port bebas dan menunggu `/readyz`. Setup login memakai admin fiktif. Bila preflight atau kesiapan gagal, hentikan dan laporkan hasilnya.

## Drive

Helper mengambil browser slot melalui `scripts/browser-slot.sh` dan Chromium headless. Ia masuk sebagai admin, membuat pengguna fiktif pada `/users`, lalu membaca baris dari DB `_test` yang sama untuk membuktikan efeknya. Role `web` tidak menjalankan scheduler, worker, atau koneksi Baileys; jangan mengubah role atau mengirim pesan untuk verifikasi ini. Alur lain pada peta belum dibuktikan otomatis oleh helper.

## Evidence

Setelah hasil sukses, periksa `test-results/verify/pengguna/screenshot.png`, `aria.yml`, dan `db.json`. Screenshot dan ARIA mencatat hasil UI, JSON mencatat baris pengguna fiktif dari DB. Berkas ini diabaikan Git. Hasil gagal tetap gagal meskipun bukti dari run sebelumnya masih ada.

## Cleanup dan helpers

Playwright menutup server/browser miliknya. Setelah preflight sukses, `scripts/verify-isolation.ts` menghapus hanya dua DB dengan slug acak run tersebut dan hanya key Redis dengan prefix run. Helper tidak menggunakan FLUSHDB atau DB dev. Bukti dipertahankan. Jika proses dihentikan paksa, periksa slug, kepemilikan, proses dan resource sebelum cleanup; jangan membunuh proses berdasarkan nama. Jangan jalankan beberapa helper dengan slug yang sama.

Gunakan `/maintain-verification-skill` untuk memperbarui peta saat aplikasi berubah.
