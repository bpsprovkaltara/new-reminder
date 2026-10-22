# Migrasi Data

Dokumen ini mencakup cara mengelola migrasi skema database dengan Prisma di proyek `new-reminder`.

---

## Skema saat ini


| Migrasi                                        | Keterangan                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `20250430100000_baseline`                      | Baseline — memetakan seluruh tabel operasional yang sudah ada (`users`, `reminder_definitions`, `reminder_completion`, `flow_state`, dll.) |
| `20250430110000_reminder_deliveries`           | Tabel baru `reminder_deliveries` untuk audit status pengiriman outbound                                                                    |
| `20260502120000_reminder_operations_dashboard` | Admin users, refresh tokens, API keys, audit log, `reminder_participants` (target `custom`)                                                |
| `20260515120000_work_teams`                    | Tabel `teams` + `team_members` — tim kerja dengan anggota per phone                                                                        |
| `20260515130000_pending_multi_row`             | `pending_reminder_context` multi-baris per telepon                                                                                         |
| `20260620120000_notifications`                 | Tabel `notifications` untuk layanan notifikasi WhatsApp ad-hoc (status, idempotency, webhook callback)                                     |
| `20260623100000_notif_idem_actor_scope`        | Idempotency per-principal: ganti unique global `idempotency_key` → composite unique `(created_by_api_key_id, idempotency_key)` (hardening IDOR) |
| `20260623110000_whatsapp_auth_state`           | Tabel `whatsapp_auth_state` — sesi Baileys dipindah dari auth-dir file ke Postgres                                                         |
| `20260822120000_reminder_delivery_unique_scheduled` | Unique constraint pengiriman `scheduled` (remediasi audit 2026-08-22)                                                                 |
| `20261022090000_reminder_delivery_unique_scheduled_excl_failed` | Unique index pengiriman `scheduled` tidak lagi mencakup row `FAILED`, agar dispatch awal yang di-rollback bisa dicoba lagi (#11) |


Secara historis reminder_deliveries diperkenalkan sebagai tabel baru; data delivery lama tidak di-backfill oleh baseline. Pada instalasi existing, pertahankan riwayat yang sudah tersimpan.

---

## Menjalankan migrasi di lingkungan baru

Pastikan `DATABASE_URL` menunjuk ke database target, lalu:

```bash
pnpm exec prisma migrate deploy
```

Perintah ini menerapkan semua migrasi yang belum diterapkan secara berurutan. Aman dijalankan ulang — Prisma melacak migrasi yang sudah diterapkan di tabel `_prisma_migrations`.

Di Docker, jalankan dari dalam container scheduler:

```bash
docker compose exec reminder-scheduler pnpm exec prisma migrate deploy
```

---

## Membuat migrasi baru

Setelah mengubah `prisma/schema.prisma`:

```bash
# Buat file migrasi baru (development)
pnpm exec prisma migrate dev --name <nama_deskriptif>

# Contoh:
pnpm exec prisma migrate dev --name add_user_timezone
```

Setelah membuat migrasi, jalankan pnpm prisma:generate agar client yang dipakai aplikasi sesuai schema.

Untuk menerapkan ke staging/produksi, gunakan `migrate deploy` (bukan `migrate dev`).

---

## Regenerasi Prisma Client

Diperlukan setelah mengubah `prisma/schema.prisma` tanpa menjalankan `migrate dev`:

```bash
pnpm exec prisma generate
```

---

## Hal yang tidak perlu di-ETL

- Tidak ada "skema Prisma baru" terpisah yang mengganti tabel lama: satu sumber kebenaran Postgres + Prisma.
- Log pengiriman lama (jika pernah ada di versi aplikasi sebelumnya) tidak dimigrasikan ke `reminder_deliveries`.

---

## Reset database lokal

```bash
pnpm exec prisma migrate reset
```

Perintah ini **menghapus seluruh data** dan menerapkan ulang semua migrasi dari awal. **Jangan jalankan di produksi.**

---

## Referensi

- Skema Prisma: [schema.prisma](../prisma/schema.prisma)
- File migrasi: [migrations](../prisma/migrations/)
- Dokumentasi Prisma Migrate: [https://www.prisma.io/docs/orm/prisma-migrate](https://www.prisma.io/docs/orm/prisma-migrate)
