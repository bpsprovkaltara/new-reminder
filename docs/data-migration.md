# Migrasi Data

Dokumen ini mencakup cara mengelola migrasi skema database dengan Prisma di proyek `new-reminder`.

---

## Skema saat ini


| Migrasi                                        | Keterangan                                                                                                                                 |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `20250430100000_baseline`                      | Baseline — memetakan seluruh tabel operasional yang sudah ada (`users`, `reminder_definitions`, `reminder_completion`, `flow_state`, dll.) |
| `20250430110000_reminder_deliveries`           | Tabel baru `reminder_deliveries` untuk audit status pengiriman outbound                                                                    |
| `20260502120000_reminder_operations_dashboard` | Admin users, refresh tokens, API keys, audit log, `reminder_participants` (target `custom`)                                                |
| `20260515120000_work_teams`                    | Model baru `Team` & `TeamMember` (M:N user↔tim); kolom `team_id` di `reminder_definitions` (FK `SET NULL`); target reminder `team` diaktifkan |
| `20260515130000_pending_multi_row`             | `pending_reminder_context` diubah dari PK tunggal `phone` ke composite `(phone, date, reminder_id)` + kolom `created_at` untuk urutan FIFO |


`reminder_deliveries` adalah tabel **baru** sejak `20250430110000` — tidak ada data historis yang perlu di-backfill.

Migrasi `20260515130000_pending_multi_row` adalah **breaking change**: PK lama `phone` dihapus dan diganti composite `(phone, date, reminder_id)`. Fungsi `db.clearPendingReminderContext(phone, reminderId, date)` kini mewajibkan parameter `reminderId`; fungsi lama `db.getPendingReminderContext()` dihapus dan diganti `db.getOldestPendingReminder(phone, date)` dan `db.listPendingReminders(phone, date)`.

---

## Menjalankan migrasi di lingkungan baru

Pastikan `DATABASE_URL` menunjuk ke database target, lalu:

```bash
npx prisma migrate deploy
```

Perintah ini menerapkan semua migrasi yang belum diterapkan secara berurutan. Aman dijalankan ulang — Prisma melacak migrasi yang sudah diterapkan di tabel `_prisma_migrations`.

Di Docker, jalankan dari dalam container scheduler:

```bash
docker compose exec reminder-scheduler npx prisma migrate deploy
```

---

## Membuat migrasi baru

Setelah mengubah `prisma/schema.prisma`:

```bash
# Buat file migrasi baru (development)
npx prisma migrate dev --name <nama_deskriptif>

# Contoh:
npx prisma migrate dev --name add_user_timezone
```

Perintah `migrate dev` juga menjalankan `prisma generate` secara otomatis untuk memperbarui Prisma Client.

Untuk menerapkan ke staging/produksi, gunakan `migrate deploy` (bukan `migrate dev`).

---

## Regenerate Prisma Client

Diperlukan setelah mengubah `prisma/schema.prisma` tanpa menjalankan `migrate dev`:

```bash
npx prisma generate
```

---

## Hal yang tidak perlu di-ETL

- Tidak ada "skema Prisma baru" terpisah yang mengganti tabel lama: satu sumber kebenaran Postgres + Prisma.
- Log pengiriman lama (jika pernah ada di versi aplikasi sebelumnya) tidak dimigrasikan ke `reminder_deliveries`.

---

## Reset database (development only)

```bash
npx prisma migrate reset
```

Perintah ini **menghapus seluruh data** dan menerapkan ulang semua migrasi dari awal. **Jangan jalankan di produksi.**

---

## Referensi

- Skema Prisma: `prisma/schema.prisma`
- File migrasi: `prisma/migrations/`
- Dokumentasi Prisma Migrate: [https://www.prisma.io/docs/orm/prisma-migrate](https://www.prisma.io/docs/orm/prisma-migrate)

