# Testing

Standar workspace ada di `TESTING.md` (§2–§4). Dokumen ini mencatat penerapannya di new-reminder.

## Database dan Redis uji

`bun run test` dan `bun run test:integration` lebih dulu menjalankan `test/support/prepare-test-db.ts`, lalu `node --test` dengan preload `test/support/test-env.ts`.

| Sumber daya | Nama |
|---|---|
| Templat Postgres | `new_reminder_<slug>_tmpl_test` |
| DB run | `new_reminder_<slug>_test` |
| Redis | `TEST_REDIS_URL`, DB 1–15 (default 15) |
| Prefix key dan antrean BullMQ | `<slug>:` (mis. `<slug>:bull:reminder-outbound`) |

- Slug `main` di checkout utama, `snake(basename)` di worktree; `TEST_DB_SLUG` menimpanya.
- Nama DB harus cocok `^[a-z0-9_]+_test$` sebelum query pertama dikirim.
- Templat dibangun ulang dengan `prisma migrate deploy` hanya bila hash `prisma/migrations` berubah (disimpan sebagai komentar DB). DB run dibuat ulang setiap run dengan `CREATE DATABASE ... TEMPLATE`.
- `TEST_DATABASE_URL` menunjuk server lokal saja, tanpa nama DB dan tanpa `?host=`. Preload mengisi `DATABASE_URL_TEST` dan menimpa `DATABASE_URL`, sehingga `DATABASE_URL` dev dari `.env` tidak pernah dipakai test. `DATABASE_URL_TEST` yang diisi tangan tetap wajib lokal dan berakhiran `_test`.
- Redis uji wajib lokal; DB 0 (dev) ditolak. Preload selalu mengisi `REDIS_URL` dan `REDIS_KEY_PREFIX`, juga untuk test yang hanya memasang placeholder.
- Tanpa `TEST_DATABASE_URL`, suite integrasi di-skip; unit test tetap jalan.
- `FLUSHALL`/`FLUSHDB` dilarang. Bersihkan hanya key dengan prefix sendiri.

`REDIS_KEY_PREFIX` juga dipakai aplikasi: semua key Redis biasa dan opsi `prefix` BullMQ (`${REDIS_KEY_PREFIX}bull`). Default kosong, jadi keyspace produksi tetap `bull:` dan `reminder:`.

```bash
cp .env.test.example .env.test   # isi USER
bun run test
```

Helper hanya membaca variabel `TEST_*` dari `.env.test`. Worktree tanpa `.env.test` memakai milik checkout utama. Suite web juga butuh `WEB_JWT_ACCESS_SECRET` (CI mengisinya; lokal dari `.env`). CI memakai `postgres:16`, `redis:7`, dan `TEST_DATABASE_URL` tanpa nama DB, sehingga run CI memakai `new_reminder_main_test` dan prefix `main:`.

## Akun uji

Sumber tunggal: `prisma/test-accounts.ts`. Sandi `TEST_PASSWORD=Test1234!` (bukan rahasia).

| Email | Kegunaan |
|---|---|
| `admin@test.local` | Admin dashboard SPA |

`AdminUser` hanya punya email dan sandi: tanpa peran, status aktif, atau unit. Akun negatif `nonaktif`, `tanpaunit`, dan `pegawai2` belum bisa diwakili tanpa perubahan skema.

## Seed dev

```bash
bun run db:seed
```

Seed membuat atau memperbarui `admin@test.local` dengan hash Argon2id; seed ulang mengembalikan sandi. Seed menolak bila `NODE_ENV=production`, host bukan localhost/127.0.0.1/[::1] (termasuk override `?host=`), atau nama DB bukan `new_reminder`, `*_dev`, `*_test`. Admin produksi tetap lewat `web:bootstrap-admin` dengan email dan sandi eksplisit; script itu tidak lagi punya default dev.

Guard DB/Redis uji ada di `test/unit/test-db.test.ts`; guard seed di `test/unit/test-accounts.test.ts`.
